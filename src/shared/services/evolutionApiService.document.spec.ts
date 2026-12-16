/// <reference types="vitest/globals" />
/**
 * Contrato do envio de DOCUMENTO pela Evolution API (Fase 2 — reenvio da nota).
 *
 * O PDF da nota sai como `POST /message/sendMedia/{instance}` em
 * **multipart/form-data** (OpenAPI 2.3.7): `number`, `mediatype=document`,
 * `media` (binário), `caption` e `fileName`, com o header `apikey`.
 *
 * O `fetch` é dublê: nenhum envio sai daqui e nenhum valor de env real é
 * usado — só o formato do pedido é verificado.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sendWhatsAppDocumentDetailed } from "./evolutionApiService";

vi.mock("@/shared/services/platformWhatsAppSettings", () => ({
  getPlatformWhatsAppSettings: vi.fn(async () => ({ outboundPaused: false })),
}));

const BASE_URL = "https://evolution.local:8080";
const API_KEY = "chave-de-teste";
const PDF = Buffer.from("%PDF-1.4 nota");

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  process.env.EVOLUTION_API_URL = BASE_URL;
  process.env.EVOLUTION_API_KEY = API_KEY;
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.EVOLUTION_API_URL;
  delete process.env.EVOLUTION_API_KEY;
});

const send = (caption = "Nota fiscal nº 1 - Documento em anexo.") =>
  sendWhatsAppDocumentDetailed(
    "(11) 99999-8888",
    { base64: PDF.toString("base64"), fileName: "nfse-000001.pdf", mimeType: "application/pdf" },
    caption,
    { instanceName: "shop-1" }
  );

const okResponse = () => ({
  ok: true,
  status: 200,
  json: async () => ({ key: { id: "BAIXA51" } }),
});

describe("sendWhatsAppDocumentDetailed — contrato multipart", () => {
  it("envia multipart com number, mediatype=document, media, caption e fileName", async () => {
    fetchMock.mockResolvedValue(okResponse());

    const result = await send();

    expect(result).toMatchObject({ ok: true, providerId: "BAIXA51", httpStatus: 200 });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${BASE_URL}/message/sendMedia/shop-1`);
    expect(init.method).toBe("POST");

    // Header só com apikey: o Content-Type com boundary é montado pelo fetch.
    expect(Object.keys(init.headers as Record<string, string>)).toEqual(["apikey"]);
    expect((init.headers as Record<string, string>).apikey).toBe(API_KEY);

    const form = init.body as FormData;
    expect(form).toBeInstanceOf(FormData);
    expect(form.get("number")).toBe("5511999998888"); // normalizado com DDI 55
    expect(form.get("mediatype")).toBe("document");
    expect(form.get("caption")).toBe("Nota fiscal nº 1 - Documento em anexo.");
    expect(form.get("fileName")).toBe("nfse-000001.pdf");

    const media = form.get("media") as File;
    expect(media.name).toBe("nfse-000001.pdf");
    expect(media.type).toBe("application/pdf");
    expect(Buffer.from(await media.arrayBuffer()).equals(PDF)).toBe(true);
  });

  it("sem caption não envia o campo (mas mantém number/media/fileName)", async () => {
    fetchMock.mockResolvedValue(okResponse());

    await sendWhatsAppDocumentDetailed(
      "11999998888",
      { base64: PDF.toString("base64"), fileName: "nfse-000001.pdf" },
      "   ",
      { instanceName: "shop-1" }
    );

    const form = fetchMock.mock.calls[0][1].body as FormData;
    expect(form.get("caption")).toBeNull();
    expect(form.get("fileName")).toBe("nfse-000001.pdf");
  });

  it("rejeição HTTP da Evolution vira errorCode sem vazar a chave da API", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 401, json: async () => ({}) });

    const result = await send();

    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe("EVOLUTION_HTTP_401");
    expect(JSON.stringify(result)).not.toContain(API_KEY);
    expect(JSON.stringify(result)).not.toContain(BASE_URL);
  });

  it("Evolution fora do ar vira EVOLUTION_UNAVAILABLE sem stack/URL no resultado", async () => {
    fetchMock.mockRejectedValue(new Error(`falha ao conectar em ${BASE_URL}`));

    const result = await send();

    expect(result).toMatchObject({ ok: false, errorCode: "EVOLUTION_UNAVAILABLE" });
    expect(JSON.stringify(result)).not.toContain(BASE_URL);
  });

  it("envio pausado na plataforma não chama o fetch", async () => {
    const { getPlatformWhatsAppSettings } =
      await import("@/shared/services/platformWhatsAppSettings");
    vi.mocked(getPlatformWhatsAppSettings).mockResolvedValueOnce({
      outboundPaused: true,
    } as never);

    const result = await send();

    expect(result).toMatchObject({ ok: false, errorCode: "OUTBOUND_PAUSED" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sem URL/chave da Evolution não chama o fetch (CHANNEL_NOT_CONFIGURED)", async () => {
    delete process.env.EVOLUTION_API_URL;

    const result = await send();

    expect(result).toMatchObject({ ok: false, errorCode: "CHANNEL_NOT_CONFIGURED" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("telefone ou arquivo inválidos retornam INVALID_DESTINATION sem fetch", async () => {
    const semArquivo = await sendWhatsAppDocumentDetailed(
      "11999998888",
      { base64: "", fileName: "nfse.pdf" },
      "caption",
      { instanceName: "shop-1" }
    );
    expect(semArquivo).toMatchObject({ ok: false, errorCode: "INVALID_DESTINATION" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
