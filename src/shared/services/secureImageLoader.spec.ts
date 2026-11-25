/// <reference types="vitest/globals" />
/**
 * Hardening do carregador remoto de imagens.
 *
 * Os testes usam DNS/requester injetados: nenhuma conexão externa é aberta.
 * As imagens são geradas em memória e verificadas apenas por bytes/metadados.
 */
import sharp from "sharp";
import {
  assertSecureImageUrl,
  isPublicIpAddress,
  loadSecureExternalImage,
  SECURE_IMAGE_MAX_BYTES,
  SecureImageError,
  type ResolvedAddress,
  type SecureHttpResponse,
  type SecureRequester,
} from "./secureImageLoader";

const PUBLIC_ADDRESS: ResolvedAddress = { address: "93.184.216.34", family: 4 };
const CLOUDINARY_URL = "https://res.cloudinary.com/agendai-cloud/image/upload/v1/test.jpg";
const GCS_URL = "https://storage.googleapis.com/agendai-bucket/test.jpg";

async function jpegBytes(width = 2, height = 2): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 40, g: 80, b: 120 },
    },
  })
    .jpeg()
    .toBuffer();
}

function response(
  body: Uint8Array,
  headers: Record<string, string> = { "content-type": "image/jpeg" },
  statusCode = 200,
): SecureHttpResponse {
  return {
    statusCode,
    headers,
    body: (async function* () {
      yield body;
    })(),
  };
}

function resolver(addresses: ResolvedAddress[] = [PUBLIC_ADDRESS]) {
  return vi.fn(async () => addresses);
}

beforeEach(() => {
  vi.stubEnv("CLOUDINARY_CLOUD_NAME", "agendai-cloud");
  vi.stubEnv("GCS_BUCKET_NAME", "agendai-bucket");
  vi.stubEnv("GCS_PUBLIC_BASE_URL", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("assertSecureImageUrl — allowlist fechada", () => {
  it("aceita somente o Cloudinary e o bucket GCS do próprio projeto", () => {
    expect(assertSecureImageUrl(CLOUDINARY_URL).hostname).toBe("res.cloudinary.com");
    expect(assertSecureImageUrl(GCS_URL).hostname).toBe("storage.googleapis.com");
  });

  it("recusa host genérico, outro tenant, protocolo, credenciais e porta alternativa", () => {
    expect(() => assertSecureImageUrl("https://example.com/image.jpg")).toThrowError(
      expect.objectContaining({ code: "host-not-allowed" }),
    );
    expect(() =>
      assertSecureImageUrl("https://res.cloudinary.com/outro-cloud/image/upload/x.jpg"),
    ).toThrowError(expect.objectContaining({ code: "host-not-allowed" }));
    expect(() =>
      assertSecureImageUrl("https://storage.googleapis.com/outro-bucket/image.jpg"),
    ).toThrowError(expect.objectContaining({ code: "host-not-allowed" }));
    expect(() => assertSecureImageUrl("http://res.cloudinary.com/agendai-cloud/x.jpg")).toThrowError(
      expect.objectContaining({ code: "protocol-not-allowed" }),
    );
    expect(() =>
      assertSecureImageUrl("https://user:secret@res.cloudinary.com/agendai-cloud/x.jpg"),
    ).toThrowError(expect.objectContaining({ code: "invalid-url" }));
    expect(() =>
      assertSecureImageUrl("https://res.cloudinary.com:8443/agendai-cloud/x.jpg"),
    ).toThrowError(expect.objectContaining({ code: "host-not-allowed" }));
  });

  it("falha fechado quando o provider não está configurado", () => {
    vi.stubEnv("CLOUDINARY_CLOUD_NAME", "");
    vi.stubEnv("GCS_BUCKET_NAME", "");
    expect(() => assertSecureImageUrl(CLOUDINARY_URL)).toThrowError(
      expect.objectContaining({ code: "host-not-allowed" }),
    );
    expect(() => assertSecureImageUrl(GCS_URL)).toThrowError(
      expect.objectContaining({ code: "host-not-allowed" }),
    );
  });
});

describe("isPublicIpAddress — bloqueio de redes especiais", () => {
  it.each([
    "0.0.0.0",
    "10.0.0.1",
    "100.64.0.1",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "192.168.0.1",
    "224.0.0.1",
    "::1",
    "fc00::1",
    "fe80::1",
    "::ffff:127.0.0.1",
    "::127.0.0.1",
    "::169.254.169.254",
    "64:ff9b::10.0.0.1",
    "64:ff9b:1::1",
    "2002:7f00:1::",
    "3fff::1",
    "ff02::1",
    "2001:db8::1",
  ])("recusa %s", (address) => {
    expect(isPublicIpAddress(address)).toBe(false);
  });

  it("aceita endereços IPv4 e IPv6 globais", () => {
    expect(isPublicIpAddress("93.184.216.34")).toBe(true);
    expect(isPublicIpAddress("2606:2800:220:1:248:1893:25c8:1946")).toBe(true);
    expect(isPublicIpAddress("2a00:1450:4001:80f::200e")).toBe(true);
  });
});

describe("loadSecureExternalImage — controles de rede e conteúdo", () => {
  it("resolve, fixa o IP validado e devolve imagem decodificada", async () => {
    const bytes = await jpegBytes();
    const resolveHost = resolver();
    const requester: SecureRequester = vi.fn(async (url, pinned) =>
      response(bytes, { "content-type": "image/jpeg", "content-length": String(bytes.length) }),
    );

    const result = await loadSecureExternalImage(CLOUDINARY_URL, { resolveHost, requester });

    expect(result.mimeType).toBe("image/jpeg");
    expect(result.width).toBe(2);
    expect(result.height).toBe(2);
    expect(result.buffer).toEqual(bytes);
    expect(resolveHost).toHaveBeenCalledWith("res.cloudinary.com");
    expect(requester).toHaveBeenCalledWith(
      expect.objectContaining({ hostname: "res.cloudinary.com" }),
      PUBLIC_ADDRESS,
      expect.any(AbortSignal),
    );
  });

  it("bloqueia DNS privado/reservado antes de qualquer requisição", async () => {
    const requester = vi.fn<SecureRequester>();
    await expect(
      loadSecureExternalImage(CLOUDINARY_URL, {
        resolveHost: resolver([{ address: "169.254.169.254", family: 4 }]),
        requester,
      }),
    ).rejects.toMatchObject({ code: "private-address" });
    expect(requester).not.toHaveBeenCalled();
  });

  it("recusa qualquer resposta DNS que contenha um endereço não público", async () => {
    const requester = vi.fn<SecureRequester>();
    await expect(
      loadSecureExternalImage(CLOUDINARY_URL, {
        resolveHost: resolver([
          PUBLIC_ADDRESS,
          { address: "10.0.0.8", family: 4 },
        ]),
        requester,
      }),
    ).rejects.toMatchObject({ code: "private-address" });
    expect(requester).not.toHaveBeenCalled();
  });

  it("revalida allowlist e DNS em cada redirect", async () => {
    const bytes = await jpegBytes();
    const resolveHost = resolver();
    const requester: SecureRequester = vi.fn(async (url) => {
      if (url.hostname === "res.cloudinary.com") {
        return {
          statusCode: 302,
          headers: { location: GCS_URL },
          body: (async function* () {})(),
          cancel: vi.fn(),
        };
      }
      return response(bytes);
    });

    const result = await loadSecureExternalImage(CLOUDINARY_URL, { resolveHost, requester });

    expect(result.buffer).toEqual(bytes);
    expect(resolveHost).toHaveBeenCalledTimes(2);
    expect(resolveHost).toHaveBeenNthCalledWith(1, "res.cloudinary.com");
    expect(resolveHost).toHaveBeenNthCalledWith(2, "storage.googleapis.com");
  });

  it("recusa redirect para host fora da allowlist", async () => {
    const requester: SecureRequester = vi.fn(async () => ({
      statusCode: 302,
      headers: { location: "https://evil.example.com/image.jpg" },
      body: (async function* () {})(),
      cancel: vi.fn(),
    }));

    await expect(
      loadSecureExternalImage(CLOUDINARY_URL, { resolveHost: resolver(), requester }),
    ).rejects.toMatchObject({ code: "host-not-allowed" });
    expect(requester).toHaveBeenCalledTimes(1);
  });

  it("limita a quantidade de redirects", async () => {
    const requester: SecureRequester = vi.fn(async () => ({
      statusCode: 302,
      headers: { location: GCS_URL },
      body: (async function* () {})(),
      cancel: vi.fn(),
    }));

    await expect(
      loadSecureExternalImage(CLOUDINARY_URL, {
        resolveHost: resolver(),
        requester,
        maxRedirects: 1,
      }),
    ).rejects.toMatchObject({ code: "too-many-redirects" });
  });

  it("recusa Content-Length acima do teto de 5 MB antes de ler o body", async () => {
    const cancel = vi.fn();
    const requester: SecureRequester = vi.fn(async () => ({
      statusCode: 200,
      headers: {
        "content-type": "image/jpeg",
        "content-length": String(SECURE_IMAGE_MAX_BYTES + 1),
      },
      body: (async function* () {})(),
      cancel,
    }));

    await expect(
      loadSecureExternalImage(CLOUDINARY_URL, { resolveHost: resolver(), requester }),
    ).rejects.toMatchObject({ code: "too-many-bytes" });
    expect(cancel).toHaveBeenCalled();
  });

  it("recusa body que ultrapassa o limite durante o streaming", async () => {
    const requester: SecureRequester = vi.fn(async () =>
      response(Buffer.alloc(9), { "content-type": "image/jpeg" }),
    );

    await expect(
      loadSecureExternalImage(CLOUDINARY_URL, {
        resolveHost: resolver(),
        requester,
        maxBytes: 8,
      }),
    ).rejects.toMatchObject({ code: "too-many-bytes" });
  });

  it("recusa content-type não imagem e magic bytes divergentes", async () => {
    const bytes = await jpegBytes();
    const textRequester: SecureRequester = vi.fn(async () =>
      response(bytes, { "content-type": "text/plain" }),
    );
    await expect(
      loadSecureExternalImage(CLOUDINARY_URL, { resolveHost: resolver(), requester: textRequester }),
    ).rejects.toMatchObject({ code: "content-type" });

    const mismatchedRequester: SecureRequester = vi.fn(async () =>
      response(bytes, { "content-type": "image/png" }),
    );
    await expect(
      loadSecureExternalImage(CLOUDINARY_URL, {
        resolveHost: resolver(),
        requester: mismatchedRequester,
      }),
    ).rejects.toMatchObject({ code: "content-type" });
  });

  it("recusa bytes que não são imagem raster", async () => {
    const requester: SecureRequester = vi.fn(async () =>
      response(Buffer.from("isto-nao-e-uma-imagem"), { "content-type": "image/jpeg" }),
    );
    await expect(
      loadSecureExternalImage(CLOUDINARY_URL, { resolveHost: resolver(), requester }),
    ).rejects.toMatchObject({ code: "invalid-image" });
  });

  it("recusa imagem acima do limite de pixels", async () => {
    const bytes = await jpegBytes(4, 4);
    const requester: SecureRequester = vi.fn(async () => response(bytes));
    await expect(
      loadSecureExternalImage(CLOUDINARY_URL, {
        resolveHost: resolver(),
        requester,
        maxInputPixels: 8,
      }),
    ).rejects.toMatchObject({ code: "pixel-limit" });
  });

  it("aplica deadline global e classifica o timeout", async () => {
    const requester: SecureRequester = vi.fn(
      async (_url, _pinned, signal) =>
        new Promise<SecureHttpResponse>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        }),
    );
    await expect(
      loadSecureExternalImage(CLOUDINARY_URL, {
        resolveHost: resolver(),
        requester,
        timeoutMs: 5,
      }),
    ).rejects.toMatchObject({ code: "timeout" });
  });

  it("usa a classe de erro tipada para todas as violações", async () => {
    await expect(
      loadSecureExternalImage("https://example.com/x.jpg", { resolveHost: resolver() }),
    ).rejects.toBeInstanceOf(SecureImageError);
  });
});
