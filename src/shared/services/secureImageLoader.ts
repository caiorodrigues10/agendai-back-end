/**
 * Carregador seguro de imagens remotas.
 *
 * Contrato do hardening:
 *  - somente HTTPS, sem credenciais na URL e sem porta alternativa;
 *  - allowlist dos assets do projeto (Cloudinary e GCS);
 *  - DNS resolvido antes da conexão, IPs privados/reservados bloqueados e IP
 *    validado fixado no lookup (impede DNS rebinding);
 *  - no máximo 2 redirects, cada salto revalidado;
 *  - deadline global de 5 s (redirects não reiniciam o relógio);
 *  - streaming com teto de 5 MB;
 *  - content-type + magic bytes + decodificação sharp com limite de pixels.
 *
 * A função não aceita data-URI: o controller carrega apenas URL externa. O
 * motor de imagens mantém seu caminho de data-URI separado para mídia já
 * validada no upload.
 */
import { lookup } from "node:dns/promises";
import https from "node:https";
import { isIP } from "node:net";
import type { LookupFunction } from "node:net";
import sharp from "sharp";

export const SECURE_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const SECURE_IMAGE_TIMEOUT_MS = 5_000;
export const SECURE_IMAGE_MAX_REDIRECTS = 2;
export const SECURE_IMAGE_MAX_INPUT_PIXELS = 16_777_216; // 4096 × 4096
export const SECURE_IMAGE_TOTAL_TIMEOUT_MS = SECURE_IMAGE_TIMEOUT_MS;

const CLOUDINARY_HOST = "res.cloudinary.com";
const GCS_HOST = "storage.googleapis.com";
const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);

export type SecureImageErrorCode =
  | "invalid-url"
  | "protocol-not-allowed"
  | "host-not-allowed"
  | "dns-failed"
  | "private-address"
  | "timeout"
  | "too-many-redirects"
  | "http-error"
  | "content-type"
  | "content-length"
  | "too-many-bytes"
  | "invalid-image"
  | "pixel-limit";

export class SecureImageError extends Error {
  constructor(
    message: string,
    readonly code: SecureImageErrorCode,
  ) {
    super(message);
    this.name = "SecureImageError";
  }
}

export type ResolvedAddress = {
  address: string;
  family: 4 | 6;
};

/**
 * Host de uma URL de imagem, sem caminho/query — seguro para log estruturado.
 * A URL completa nunca deve ser registrada (pode conter credenciais ou
 * identificadores privados).
 */
export function safeImageHost(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

/**
 * Motivo estável da falha de carregamento. A mensagem original pode conter a
 * URL — por isso só o código é exposto para log.
 */
export function secureImageFailureReason(
  error: unknown
): SecureImageErrorCode | "load-failed" {
  return error instanceof SecureImageError ? error.code : "load-failed";
}

export type SecureHttpResponse = {
  statusCode: number;
  headers: Record<string, string | string[] | undefined>;
  body: AsyncIterable<Uint8Array>;
  /** Interrompe o body quando o redirect é descartado. */
  cancel?: () => void;
};

export type SecureHostResolver = (hostname: string) => Promise<ResolvedAddress[]>;
export type SecureRequester = (
  url: URL,
  pinnedAddress: ResolvedAddress,
  signal: AbortSignal,
) => Promise<SecureHttpResponse>;

export type SecureImageLoaderOptions = {
  resolveHost?: SecureHostResolver;
  requester?: SecureRequester;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  maxInputPixels?: number;
};

export type SecureImageResult = {
  buffer: Buffer;
  mimeType: "image/jpeg" | "image/png" | "image/webp" | "image/gif" | "image/avif";
  width: number;
  height: number;
};

function trimmedEnv(name: string): string {
  return (process.env[name] ?? "").trim();
}

function cloudinaryPathCloud(url: URL): string {
  const raw = url.pathname.split("/").filter(Boolean)[0] ?? "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function normalizedBaseUrl(raw: string): URL | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return url;
  } catch {
    return null;
  }
}

/**
 * Allowlist fechada dos URLs públicos produzidos pelos providers do projeto.
 * O bucket/nome do cloud não vem da URL: precisa bater com a configuração do
 * ambiente, impedindo que o host oficial seja usado como proxy para outro
 * tenant.
 */
export function assertSecureImageUrl(rawUrl: string): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new SecureImageError("URL de imagem inválida", "invalid-url");
  }
  if (url.protocol !== "https:") {
    throw new SecureImageError("Protocolo de imagem não permitido; use HTTPS", "protocol-not-allowed");
  }
  if (url.username || url.password) {
    throw new SecureImageError("URL de imagem com credenciais não permitida", "invalid-url");
  }
  if (url.port && url.port !== "443") {
    throw new SecureImageError("Porta de imagem não permitida", "host-not-allowed");
  }

  const host = url.hostname.toLowerCase();
  const cloudName = trimmedEnv("CLOUDINARY_CLOUD_NAME");
  if (host === CLOUDINARY_HOST) {
    if (!cloudName) {
      throw new SecureImageError(
        "Cloudinary não configurado (CLOUDINARY_CLOUD_NAME) — imagem recusada",
        "host-not-allowed",
      );
    }
    if (cloudinaryPathCloud(url) !== cloudName) {
      throw new SecureImageError("Cloudinary de outro projeto — imagem recusada", "host-not-allowed");
    }
    return url;
  }

  const bucket = trimmedEnv("GCS_BUCKET_NAME");
  if (host === GCS_HOST) {
    if (!bucket) {
      throw new SecureImageError(
        "GCS não configurado (GCS_BUCKET_NAME) — imagem recusada",
        "host-not-allowed",
      );
    }
    const objectBucket = url.pathname.split("/").filter(Boolean)[0] ?? "";
    let decodedBucket = objectBucket;
    try {
      decodedBucket = decodeURIComponent(objectBucket);
    } catch {
      // pathname malformado simplesmente não casa com o bucket configurado.
    }
    if (decodedBucket !== bucket) {
      throw new SecureImageError("Bucket de storage diferente do projeto — imagem recusada", "host-not-allowed");
    }
    return url;
  }

  // O provider GCS aceita uma base pública customizada. Quando configurada,
  // somente esse origin/path exato é aceito; nenhum host genérico é liberado.
  const customBaseRaw = trimmedEnv("GCS_PUBLIC_BASE_URL");
  if (customBaseRaw) {
    const customBase = normalizedBaseUrl(customBaseRaw);
    if (!customBase) {
      throw new SecureImageError("GCS_PUBLIC_BASE_URL inválida — imagem recusada", "host-not-allowed");
    }
    if (customBase.hostname.toLowerCase() === host) {
      const basePath = customBase.pathname.replace(/\/$/, "");
      if (!basePath || url.pathname === basePath || url.pathname.startsWith(`${basePath}/`)) {
        return url;
      }
    }
  }

  throw new SecureImageError(`Host de imagem não permitido: ${host}`, "host-not-allowed");
}

function ipv4ToNumber(address: string): number | null {
  const parts = address.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet < 0 || octet > 255) return null;
    value = value * 256 + octet;
  }
  return value >>> 0;
}

function ipv4Cidr(address: string, cidr: string): boolean {
  const value = ipv4ToNumber(address);
  if (value === null) return false;
  const [base, prefixRaw] = cidr.split("/");
  const baseValue = ipv4ToNumber(base);
  const prefix = Number(prefixRaw);
  if (baseValue === null || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) return false;
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return (value & mask) >>> 0 === (baseValue & mask) >>> 0;
}

const BLOCKED_IPV4_CIDRS = [
  "0.0.0.0/8", // this network
  "10.0.0.0/8", // private
  "100.64.0.0/10", // carrier-grade NAT
  "127.0.0.0/8", // loopback
  "169.254.0.0/16", // link-local + metadata (169.254.169.254)
  "172.16.0.0/12", // private
  "192.0.0.0/24", // IETF protocol assignments
  "192.0.2.0/24", // documentation
  "192.88.99.0/24", // 6to4 relay anycast
  "192.168.0.0/16", // private
  "198.18.0.0/15", // benchmark
  "198.51.100.0/24", // documentation
  "203.0.113.0/24", // documentation
  "224.0.0.0/4", // multicast
  "240.0.0.0/4", // reserved + broadcast
];

function parseIpv6(address: string): bigint | null {
  let normalized = address.toLowerCase().split("%")[0] ?? "";
  if (normalized.startsWith("[") && normalized.endsWith("]")) {
    normalized = normalized.slice(1, -1);
  }
  if (!normalized.includes(":")) return null;

  // IPv4-embedded (::ffff:127.0.0.1) vira dois grupos hexadecimais.
  const lastColon = normalized.lastIndexOf(":");
  const tail = normalized.slice(lastColon + 1);
  if (tail.includes(".")) {
    const v4 = ipv4ToNumber(tail);
    if (v4 === null) return null;
    const high = (v4 >>> 16) & 0xffff;
    const low = v4 & 0xffff;
    normalized = `${normalized.slice(0, lastColon + 1)}${high.toString(16)}:${low.toString(16)}`;
  }

  const [leftRaw, rightRaw] = normalized.split("::");
  if (leftRaw === undefined || rightRaw === undefined) return null;
  const left = leftRaw ? leftRaw.split(":") : [];
  const right = rightRaw ? rightRaw.split(":") : [];
  if (left.length + right.length > 8) return null;
  const missing = 8 - left.length - right.length;
  const groups =
    normalized.includes("::")
      ? [...left, ...Array.from({ length: missing }, () => "0"), ...right]
      : left;
  if (groups.length !== 8 || groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return null;

  return groups.reduce((value, group) => (value << 16n) | BigInt(`0x${group}`), 0n);
}

function ipv6Cidr(address: string, cidr: string): boolean {
  const value = parseIpv6(address);
  if (value === null) return false;
  const [base, prefixRaw] = cidr.split("/");
  const baseValue = parseIpv6(base);
  const prefix = Number(prefixRaw);
  if (baseValue === null || !Number.isInteger(prefix) || prefix < 0 || prefix > 128) return false;
  const mask = prefix === 0 ? 0n : ((1n << BigInt(prefix)) - 1n) << BigInt(128 - prefix);
  return (value & mask) === (baseValue & mask);
}

const BLOCKED_IPV6_CIDRS = [
  "::/128", // unspecified
  "::1/128", // loopback
  "::/96", // IPv4-compatible (ex.: ::127.0.0.1, ::169.254.169.254)
  "::ffff:0:0/96", // IPv4 mapped (revalidado abaixo)
  "64:ff9b::/96", // NAT64 well-known prefix
  "64:ff9b:1::/48", // local-use NAT64
  "100::/64", // discard-only
  "2001::/23", // IETF protocol assignments (inclui benchmarks/ORCHID)
  "2001:db8::/32", // documentation
  "2002::/16", // 6to4 (embarca IPv4 legado)
  "3fff::/20", // documentation (RFC 9637)
  "fc00::/7", // unique local, inclui metadata IPv6 fd00:ec2::254
  "fe80::/10", // link-local
  "ff00::/8", // multicast
];

/** Endereço público global; qualquer faixa especial/reservada é recusada. */
export function isPublicIpAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) {
    return !BLOCKED_IPV4_CIDRS.some((cidr) => ipv4Cidr(address, cidr));
  }
  if (family !== 6) return false;

  const normalized = address.toLowerCase().split("%")[0] ?? "";
  const mapped = normalized.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (mapped?.[1]) return isPublicIpAddress(mapped[1]);
  return !BLOCKED_IPV6_CIDRS.some((cidr) => ipv6Cidr(address, cidr));
}

async function defaultResolveHost(hostname: string): Promise<ResolvedAddress[]> {
  const entries = await lookup(hostname, { all: true, verbatim: true });
  return entries.map((entry) => ({
    address: entry.address,
    family: entry.family === 6 ? 6 : 4,
  }));
}

function requesterWithPinnedAddress(address: ResolvedAddress): LookupFunction {
  return (_hostname, options, callback) => {
    if (options.all) {
      callback(null, [{ address: address.address, family: address.family }]);
      return;
    }
    callback(null, address.address, address.family);
  };
}

function defaultRequester(
  url: URL,
  pinnedAddress: ResolvedAddress,
  signal: AbortSignal,
): Promise<SecureHttpResponse> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new SecureImageError("Tempo total da carga de imagem excedido", "timeout"));
      return;
    }

    const request = https.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || 443,
        path: `${url.pathname}${url.search}`,
        method: "GET",
        headers: {
          host: url.host,
          accept: "image/jpeg,image/png,image/webp,image/gif,image/avif",
          "user-agent": "AgendaJa-SecureImage/1.0",
        },
        servername: url.hostname,
        lookup: requesterWithPinnedAddress(pinnedAddress),
        agent: false,
      },
      (response) => {
        const cleanup = (): void => signal.removeEventListener("abort", onAbort);
        response.once("end", cleanup);
        response.once("close", cleanup);
        resolve({
          statusCode: response.statusCode ?? 0,
          headers: response.headers,
          body: response,
          cancel: () => response.destroy(),
        });
      },
    );

    const onAbort = (): void => {
      request.destroy(new SecureImageError("Tempo total da carga de imagem excedido", "timeout"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    request.once("error", (error) => {
      signal.removeEventListener("abort", onAbort);
      reject(error);
    });
    request.end();
  });
}

function headerValue(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  const value = headers[name] ?? headers[name.toLowerCase()];
  if (Array.isArray(value)) return value[0];
  return value;
}

export type ImageMagic = "jpeg" | "png" | "webp" | "gif" | "avif" | null;

export function sniffImageMagic(bytes: Buffer): ImageMagic {
  if (bytes.length < 12) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "png";
  }
  if (bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP") {
    return "webp";
  }
  const gif = bytes.subarray(0, 6).toString("ascii");
  if (gif === "GIF87a" || gif === "GIF89a") return "gif";
  if (
    bytes.subarray(4, 8).toString("ascii") === "ftyp" &&
    ["avif", "avis"].includes(bytes.subarray(8, 12).toString("ascii").toLowerCase())
  ) {
    return "avif";
  }
  return null;
}

const MIME_BY_MAGIC: Record<Exclude<ImageMagic, null>, SecureImageResult["mimeType"]> = {
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
};

function contentTypeMatches(mimeType: string, magic: Exclude<ImageMagic, null>): boolean {
  const normalized = mimeType.toLowerCase().split(";")[0]?.trim() ?? "";
  if (normalized === "image/jpg" && magic === "jpeg") return true;
  return normalized === MIME_BY_MAGIC[magic];
}

function abortError<T>(promise: Promise<T>, signal: AbortSignal, timeoutMs: number): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(new SecureImageError(`Tempo total da carga de imagem excedido (${timeoutMs} ms)`, "timeout"));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(new SecureImageError(`Tempo total da carga de imagem excedido (${timeoutMs} ms)`, "timeout"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

/**
 * Baixa e valida uma imagem remota. Cada redirect resolve e valida o DNS de
 * novo; o IP usado na conexão é exatamente o IP validado.
 */
export async function loadSecureExternalImage(
  rawUrl: string,
  options: SecureImageLoaderOptions = {},
): Promise<SecureImageResult> {
  const timeoutMs = options.timeoutMs ?? SECURE_IMAGE_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? SECURE_IMAGE_MAX_BYTES;
  const maxRedirects = options.maxRedirects ?? SECURE_IMAGE_MAX_REDIRECTS;
  const maxInputPixels = options.maxInputPixels ?? SECURE_IMAGE_MAX_INPUT_PIXELS;
  const resolveHost = options.resolveHost ?? defaultResolveHost;
  const requester = options.requester ?? defaultRequester;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let currentUrl = assertSecureImageUrl(rawUrl);
    let redirects = 0;

    for (;;) {
      const resolved = await abortError(resolveHost(currentUrl.hostname), controller.signal, timeoutMs);
      if (!resolved.length) {
        throw new SecureImageError(`DNS sem endereços para ${currentUrl.hostname}`, "dns-failed");
      }
      for (const entry of resolved) {
        if (!isPublicIpAddress(entry.address)) {
          throw new SecureImageError(
            `Endereço não público bloqueado para ${currentUrl.hostname}: ${entry.address}`,
            "private-address",
          );
        }
      }
      const pinned = resolved.find((entry) => entry.family === 4) ?? resolved[0]!;

      let response: SecureHttpResponse;
      try {
        response = await abortError(requester(currentUrl, pinned, controller.signal), controller.signal, timeoutMs);
      } catch (error) {
        if (controller.signal.aborted) {
          throw new SecureImageError(`Tempo total da carga de imagem excedido (${timeoutMs} ms)`, "timeout");
        }
        throw error;
      }

      if (REDIRECT_CODES.has(response.statusCode)) {
        const location = headerValue(response.headers, "location");
        response.cancel?.();
        if (!location) {
          throw new SecureImageError("Redirecionamento sem Location", "http-error");
        }
        if (redirects >= maxRedirects) {
          throw new SecureImageError(
            `Muitos redirecionamentos (máximo ${maxRedirects})`,
            "too-many-redirects",
          );
        }
        redirects += 1;
        currentUrl = assertSecureImageUrl(new URL(location, currentUrl).toString());
        continue;
      }

      if (response.statusCode < 200 || response.statusCode >= 300) {
        response.cancel?.();
        throw new SecureImageError(`Falha ao baixar imagem (${response.statusCode})`, "http-error");
      }

      const contentLengthRaw = headerValue(response.headers, "content-length");
      if (contentLengthRaw) {
        const contentLength = Number(contentLengthRaw);
        if (!Number.isFinite(contentLength) || contentLength < 0) {
          throw new SecureImageError("Content-Length inválido", "content-length");
        }
        if (contentLength > maxBytes) {
          response.cancel?.();
          throw new SecureImageError("Imagem acima do limite de 5 MB", "too-many-bytes");
        }
      }

      const chunks: Buffer[] = [];
      let bytes = 0;
      try {
        // O streaming inteiro fica sob o mesmo deadline: um servidor que
        // cospe bytes devagar não pode segurar o worker para sempre.
        await abortError(
          (async () => {
            for await (const chunk of response.body) {
              const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
              bytes += buffer.length;
              if (bytes > maxBytes) {
                response.cancel?.();
                throw new SecureImageError("Imagem acima do limite de 5 MB", "too-many-bytes");
              }
              chunks.push(buffer);
            }
          })(),
          controller.signal,
          timeoutMs,
        );
      } catch (error) {
        if (error instanceof SecureImageError) throw error;
        if (controller.signal.aborted) {
          throw new SecureImageError(`Tempo total da carga de imagem excedido (${timeoutMs} ms)`, "timeout");
        }
        throw error;
      }

      const buffer = Buffer.concat(chunks, bytes);
      const contentType = headerValue(response.headers, "content-type")?.toLowerCase().trim() ?? "";
      if (!contentType.startsWith("image/")) {
        throw new SecureImageError(`content-type não é imagem: ${contentType || "(ausente)"}`, "content-type");
      }

      const magic = sniffImageMagic(buffer);
      if (!magic) {
        throw new SecureImageError("Bytes não correspondem a uma imagem raster válida", "invalid-image");
      }
      if (!contentTypeMatches(contentType, magic)) {
        throw new SecureImageError(
          `content-type ${contentType} não corresponde ao formato ${magic}`,
          "content-type",
        );
      }

      let width: number | undefined;
      let height: number | undefined;
      try {
        // O deadline cobre também a decodificação: um payload hostil não pode
        // prender o worker depois que os bytes já passaram nos limites.
        const metadata = await abortError(
          sharp(buffer, { limitInputPixels: maxInputPixels, failOn: "error" }).metadata(),
          controller.signal,
          timeoutMs,
        );
        width = metadata.width;
        height = metadata.height;
        if (!width || !height) throw new Error("dimensões ausentes");
        if (width * height > maxInputPixels) {
          throw new SecureImageError(
            `Imagem acima do limite de ${maxInputPixels} pixels`,
            "pixel-limit",
          );
        }
        // Forces a real decode; metadata-only validation não detecta JPEG
        // truncado/corrompido nem poluição de payload.
        await abortError(
          sharp(buffer, { limitInputPixels: maxInputPixels, failOn: "error" }).stats(),
          controller.signal,
          timeoutMs,
        );
      } catch (error) {
        if (error instanceof SecureImageError) throw error;
        throw new SecureImageError(
          `Imagem inválida ou acima do limite de pixels: ${error instanceof Error ? error.message : String(error)}`,
          error instanceof Error &&
          (/limit input pixels/i.test(error.message) || /pixel limit/i.test(error.message))
            ? "pixel-limit"
            : "invalid-image",
        );
      }

      return {
        buffer,
        mimeType: MIME_BY_MAGIC[magic],
        width,
        height,
      };
    }
  } finally {
    clearTimeout(timer);
  }
}
