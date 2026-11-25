import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import { assertAllowedUrl, loadProcessedPhoto, PhotoError } from "./image";

/**
 * Suíte do carregador do motor. Cobertura original (allowlist, data-URI,
 * Cloudinary, bloqueio de SSRF e resposta que não é imagem) preservada e
 * atualizada para o hardening atual: HTTPS obrigatório em qualquer ambiente,
 * sem flag que reabra loopback. O fluxo de redirecionamento foi movido para
 * `shared/services/secureImageLoader.spec.ts`, que é onde os saltos são
 * revalidados (allowlist, DNS/IP a cada redirect e teto de redirects).
 */

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("assertAllowedUrl — allowlist", () => {
  it("aceita data-URI e rejeita host/protocolo fora da allowlist", () => {
    expect(() => assertAllowedUrl("data:image/png;base64,AAAA")).not.toThrow();
    expect(() => assertAllowedUrl("https://evil.example.com/a.jpg")).toThrow(PhotoError);
    expect(() => assertAllowedUrl("file:///etc/passwd")).toThrow(/Protocolo/);
    expect(() => assertAllowedUrl("não é url")).toThrow(/inválida/);
  });

  it("aceita só o Cloudinary do projeto (CLOUDINARY_CLOUD_NAME)", () => {
    vi.stubEnv("CLOUDINARY_CLOUD_NAME", "meu-cloud");
    expect(() => assertAllowedUrl("https://res.cloudinary.com/meu-cloud/image/upload/v1/x.png")).not.toThrow();
    expect(() => assertAllowedUrl("https://res.cloudinary.com/outro-cloud/image/upload/x.png")).toThrow(
      /Cloudinary de outro projeto/
    );
    expect(() => assertAllowedUrl("http://res.cloudinary.com/meu-cloud/x.png")).toThrow(/HTTPS|Protocolo/);
  });

  it("sem CLOUDINARY_CLOUD_NAME nenhum URL do cloudinary é aceito", () => {
    vi.stubEnv("CLOUDINARY_CLOUD_NAME", "");
    expect(() => assertAllowedUrl("https://res.cloudinary.com/meu-cloud/x.png")).toThrow(/não configurado/);
  });

  it("bloqueia HTTP e loopback em qualquer ambiente", () => {
    expect(() => assertAllowedUrl("http://127.0.0.1:3000/a.jpg")).toThrow(/HTTPS/);
    expect(() => assertAllowedUrl("http://localhost:3000/a.jpg")).toThrow(/HTTPS/);

    vi.stubEnv("NODE_ENV", "production");
    expect(() => assertAllowedUrl("http://127.0.0.1:3000/a.jpg")).toThrow(/HTTPS/);
    expect(() => assertAllowedUrl("http://localhost/a.jpg")).toThrow(/HTTPS/);

    // Nenhuma flag de ambiente reabre o protocolo inseguro.
    vi.stubEnv("POST_IMAGE_ALLOW_LOOPBACK", "1");
    expect(() => assertAllowedUrl("http://127.0.0.1:3000/a.jpg")).toThrow(/HTTPS/);
  });

  it("recusa o destino de um redirect que sai da allowlist", async () => {
    // O motor não precisa baixar para saber: o host de destino é recusado
    // antes de qualquer requisição (a revalidação por salto vive no loader).
    await expect(loadProcessedPhoto("https://evil.example.com/redirected.png")).rejects.toThrow(
      /Host de imagem não permitido: evil\.example\.com/
    );
    expect(() => assertAllowedUrl("https://169.254.169.254/latest/meta-data/")).toThrow(PhotoError);
  });
});

describe("fetch remoto", () => {
  it("recusa carregamento HTTP sem tocar a rede", async () => {
    await expect(loadProcessedPhoto("http://127.0.0.1:1/x.png")).rejects.toThrow(
      /HTTPS|Protocolo/,
    );
  });

  it("recusa host fora da allowlist antes de buscar", async () => {
    await expect(loadProcessedPhoto("https://evil.example.com/x.png")).rejects.toThrow(
      /Host de imagem não permitido/,
    );
  });

  it("recusa resposta que não é imagem", async () => {
    await expect(loadProcessedPhoto("data:image/png;base64,AAAA")).rejects.toThrow(PhotoError);
  });
});

describe("stocks locais", () => {
  it("carrega e processa uma variante da Fase 2 em `stocks/gen`", async () => {
    const jpeg = await loadProcessedPhoto("barbershop-b");
    expect(jpeg.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    const metadata = await sharp(jpeg).metadata();
    expect(metadata.format).toBe("jpeg");
    expect(metadata.width).toBeGreaterThan(0);
    expect(metadata.height).toBeGreaterThan(0);
    expect(Math.max(metadata.width ?? 0, metadata.height ?? 0)).toBeLessThanOrEqual(1080);
  });

  it("preserva o lookup do stock legado na raiz de `stocks`", async () => {
    const jpeg = await loadProcessedPhoto("barber-editorial");
    expect(jpeg.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
  });

  it("lança PhotoError para stock inexistente", async () => {
    await expect(loadProcessedPhoto("stock-que-nao-existe")).rejects.toThrow(/Stock desconhecido/);
  });
});
