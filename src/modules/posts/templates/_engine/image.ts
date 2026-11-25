/**
 * Fetch + processamento de fotos do motor, com cache LRU.
 *
 * Regras:
 *  - Só baixa de HTTPS oficial do projeto: Cloudinary do próprio cloud e GCS
 *    do bucket configurado; data-URI aceito direto (mídia já validada).
 *  - O carregador compartilhado aplica DNS/IP privado, redirects revalidados,
 *    deadline global, limite de bytes/pixels, content-type e magic bytes.
 *  - Cacheia a foto JÁ redimensionada (≤1080, buffer JPEG) — nunca raster cru.
 *  - Falha de foto → `PhotoError`; o motor tenta o stock do segmento e, se
 *    nada responder, segue sem a camada (nunca 500).
 *  - Cache LRU: 50 fotos processadas + 100 prévias renderizadas.
 */
import sharp from "sharp";
import fs from "node:fs";
import path from "node:path";
import {
  assertSecureImageUrl,
  loadSecureExternalImage,
  SECURE_IMAGE_MAX_BYTES,
  SECURE_IMAGE_MAX_INPUT_PIXELS,
} from "@/shared/services/secureImageLoader";

const MAX_DIM = 1080;
const MAX_BYTES = SECURE_IMAGE_MAX_BYTES;

// ─── Stocks (ilustrações de fallback por segmento) ──────────────────────────
const STOCK_DIR_CANDIDATES = [
  // Fallbacks por segmento da Fase 2 (23 peles × 3 chaves registradas).
  path.join(__dirname, "..", "assets", "stocks", "gen"),
  path.join(__dirname, "..", "assets", "stocks"),
  // bundle compilado do worker: dist/shared/infra/worker → dist/…
  path.join(__dirname, "..", "..", "..", "modules", "posts", "templates", "assets", "stocks", "gen"),
  path.join(__dirname, "..", "..", "..", "modules", "posts", "templates", "assets", "stocks"),
  path.join(process.cwd(), "dist", "modules", "posts", "templates", "assets", "stocks", "gen"),
  path.join(process.cwd(), "dist", "modules", "posts", "templates", "assets", "stocks"),
  path.join(process.cwd(), "src", "modules", "posts", "templates", "assets", "stocks", "gen"),
  path.join(process.cwd(), "src", "modules", "posts", "templates", "assets", "stocks"),
];
const stockCache = new Map<string, Buffer>();

function loadStockBytes(key: string): Buffer {
  const hit = stockCache.get(key);
  if (hit) return hit;
  const fileNames = [`${key}.jpg`, `${key.replace(/-(?:b|c)$/, "-a")}.jpg`];
  // Procura em todos os diretórios. O legado vive em `stocks/` e os fallbacks
  // por segmento em `stocks/gen/`; escolher apenas o primeiro diretório
  // existente faria a arte da Fase 2 ser silenciosamente descartada.
  let file: string | undefined;
  for (const dir of STOCK_DIR_CANDIDATES) {
    for (const fileName of fileNames) {
      const candidate = path.join(dir, fileName);
      if (fs.existsSync(candidate)) {
        file = candidate;
        break;
      }
    }
    if (file) break;
  }
  if (!file) throw new PhotoError(`Stock desconhecido: ${key}`);
  const buf = fs.readFileSync(file);
  stockCache.set(key, buf);
  return buf;
}

export class PhotoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PhotoError";
  }
}

// ─── LRU simples por tamanho ─────────────────────────────────────────────────
class LRU<K, V> {
  private map = new Map<K, V>();
  constructor(private max: number) {}
  get(k: K): V | undefined {
    if (!this.map.has(k)) return undefined;
    const v = this.map.get(k)!;
    this.map.delete(k);
    this.map.set(k, v); // reinsert = mais recente
    return v;
  }
  set(k: K, v: V): void {
    if (this.map.has(k)) this.map.delete(k);
    this.map.set(k, v);
    if (this.map.size > this.max) {
      const oldest = this.map.keys().next().value as K;
      this.map.delete(oldest);
    }
  }
  get size(): number {
    return this.map.size;
  }
}

// Cache de fotos processadas (chave = src; o JPEG ≤1080 é independente do rect)
// e de prévias já renderizadas (chave = spec serializada). Limites: 50 / 100.
const photoCache = new LRU<string, Buffer>(50);
const previewRenderCache = new LRU<string, Buffer>(100);

// ─── Validação ───────────────────────────────────────────────────────────────
/** Data-URI já validada no upload ou URL oficial remote. */
export function assertAllowedUrl(url: string): void {
  if (url.startsWith("data:")) return;
  try {
    assertSecureImageUrl(url);
  } catch (error) {
    throw new PhotoError(error instanceof Error ? error.message : "URL de imagem não permitida");
  }
}

function sniffImageMagic(bytes: Buffer): "jpeg" | "png" | "webp" | "gif" | null {
  if (bytes.length < 12) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return "png";
  }
  if (bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP") {
    return "webp";
  }
  const gif = bytes.subarray(0, 6).toString("ascii");
  if (gif === "GIF87a" || gif === "GIF89a") return "gif";
  return null;
}

// ─── Fetch de bytes ──────────────────────────────────────────────────────────
async function fetchBytes(url: string): Promise<Buffer> {
  assertAllowedUrl(url);
  if (url.startsWith("data:")) {
    const match = /^data:image\/[a-z0-9.+-]+;base64,([a-z0-9+/=\s]+)$/i.exec(url);
    if (!match?.[1]) throw new PhotoError("data-URI malformado");
    const buf = Buffer.from(match[1], "base64");
    if (buf.length > MAX_BYTES) throw new PhotoError("Imagem acima do limite de bytes");
    if (!sniffImageMagic(buf)) throw new PhotoError("Bytes não correspondem a uma imagem");
    return buf;
  }

  try {
    const result = await loadSecureExternalImage(url);
    return result.buffer;
  } catch (error) {
    throw new PhotoError(
      `Falha ao baixar imagem: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

// ─── Processamento (resize ≤1080 → JPEG) ────────────────────────────────────
async function processToJpeg(input: Buffer): Promise<Buffer> {
  return sharp(input, {
    limitInputPixels: SECURE_IMAGE_MAX_INPUT_PIXELS,
    failOn: "error",
    sequentialRead: true,
  })
    .resize({ width: MAX_DIM, height: MAX_DIM, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 88, chromaSubsampling: "4:4:4" })
    .toBuffer();
}

/**
 * Obtém a foto já redimensionada (JPEG ≤1080). Cacheia o resultado processado.
 * `src` pode ser URL host-permitida, data-URI, ou stock key (ex.: "barber").
 * Lança `PhotoError` em qualquer falha (o chamador aplica fallback).
 */
export async function loadProcessedPhoto(
  src: string,
  cacheKeyExtra = ""
): Promise<Buffer> {
  const key = `${src}#${cacheKeyExtra}`;
  const hit = photoCache.get(key);
  if (hit) return hit;
  const isStock = !/^(https?:|data:)/.test(src);
  const raw = isStock ? loadStockBytes(src) : await fetchBytes(src);
  const jpeg = await processToJpeg(raw);
  photoCache.set(key, jpeg);
  return jpeg;
}

/** Prévia renderizada (JPEG 540) — LRU de 100 entradas, chave = spec. */
export function previewRenderGet(key: string): Buffer | undefined {
  return previewRenderCache.get(key);
}

export function previewRenderSet(key: string, buffer: Buffer): void {
  previewRenderCache.set(key, buffer);
}

/** Métricas de cache (para telemetria/testes). */
export function photoCacheStats(): { photos: number; previews: number } {
  return { photos: photoCache.size, previews: previewRenderCache.size };
}
