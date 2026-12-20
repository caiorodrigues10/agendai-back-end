import { describe, it, expect, vi } from "vitest";
import { FocusNfeInvoiceProvider, buildFocusNfePayload, focusNfeRef } from "./focusNfeProvider";
import { resolveInvoiceProvider } from "./index";
import type { ProviderInvoiceInput, ProviderSettings } from "./types";

const CPF = "52998224725";
const CNPJ = "12345678000195";
const TOKEN = "token-de-teste";
/**
 * CNPJ público do Banco do Brasil (fonte: bb.com.br/site/sobre-nos).
 * Usado APENAS como tomador fictício nos testes: nunca como prestador/emissor.
 */
const BB_CNPJ_MASKED = "00.000.000/0001-91";
const BB_CNPJ = "00000000000191";

const settings: ProviderSettings = {
  cnpj: CNPJ,
  legalName: "Barbearia X",
  municipalRegistration: "123",
  serviceCode: "06.01.01",
  issRate: 2.5,
  environment: "HOMOLOGATION",
  sequenceNumber: 0,
  certificatePfxBase64: null,
  certificatePassword: null,
  notaasApiKey: null,
  focusNfeApiToken: TOKEN,
  municipalityCode: "4106902",
  focusNfeSerie: 1,
  focusNfeSimplesNacionalOption: 1,
  focusNfeRegimeEspecialTributacao: 0,
  focusNfeTributacaoIss: 1,
};

const invoice: ProviderInvoiceInput = {
  id: "11111111-2222-3333-4444-555555555555",
  recipientName: "Ana Souza",
  recipientDoc: CPF,
  recipientEmail: null,
  description: "Corte",
  serviceValue: 100,
  issValue: 2.5,
  attempt: 1,
  dps: {
    serie: 1,
    numero: 7,
    dataEmissao: "2026-12-19T12:00:00.000Z",
    dataCompetencia: "2026-12-19",
  },
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

function build(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => handler(url, init ?? {}));
  return {
    fetchImpl,
    provider: new FocusNfeInvoiceProvider(fetchImpl, "https://focus.test/v2"),
  };
}

const headerOf = (init: RequestInit, name: string) =>
  (init.headers as Record<string, string> | undefined)?.[name];

describe("FocusNfeInvoiceProvider — montagem da DPS", () => {
  it("CNPJ do prestador vai em cnpj_prestador e o tomador CPF em cpf_tomador", () => {
    const body = buildFocusNfePayload(settings, invoice);
    expect(body).toMatchObject({
      cnpj_prestador: CNPJ,
      cpf_tomador: CPF,
      codigo_municipio_emissora: 4106902,
      codigo_municipio_prestacao: 4106902,
      codigo_tributacao_nacional_iss: "060101",
      serie_dps: 1,
      numero_dps: 7,
      data_competencia: "2026-12-19",
      valor_servico: 100,
      tributacao_iss: 1,
    });
    expect(body).not.toHaveProperty("cpf_prestador");
  });

  it("CPF do prestador vai em cpf_prestador (sem cnpj_prestador)", () => {
    const body = buildFocusNfePayload({ ...settings, cnpj: CPF }, invoice);
    expect(body.cpf_prestador).toBe(CPF);
    expect(body).not.toHaveProperty("cnpj_prestador");
  });

  it("tomador CNPJ vai em cnpj_tomador", () => {
    const body = buildFocusNfePayload(settings, { ...invoice, recipientDoc: CNPJ });
    expect(body.cnpj_tomador).toBe(CNPJ);
    expect(body).not.toHaveProperty("cpf_tomador");
  });

  it("CNPJ público do Banco do Brasil entra só como tomador, nunca como prestador", () => {
    const body = buildFocusNfePayload(settings, {
      ...invoice,
      recipientDoc: BB_CNPJ_MASKED,
    });
    expect(body.cnpj_tomador).toBe(BB_CNPJ);
    expect(body).not.toHaveProperty("cpf_tomador");
    // O emissor continua sendo o da configuração de teste.
    expect(body.cnpj_prestador).toBe(CNPJ);
    expect(body.cnpj_prestador).not.toBe(BB_CNPJ);
    expect(body).not.toHaveProperty("cpf_prestador");
  });

  it("recusa CNPJ alfanumérico: o contrato da Focus descreve Integer[14]", () => {
    expect(() => buildFocusNfePayload({ ...settings, cnpj: "AB123456780026" }, invoice)).toThrow(
      /CPF|CNPJ/
    );
  });

  it("recusa documento inválido, município sem 7 dígitos, serviço sem 6 dígitos e DPS ausente", () => {
    expect(() => buildFocusNfePayload({ ...settings, cnpj: "123" }, invoice)).toThrow();
    expect(() => buildFocusNfePayload({ ...settings, municipalityCode: "123" }, invoice)).toThrow(
      /IBGE/
    );
    expect(() => buildFocusNfePayload({ ...settings, serviceCode: "1.01" }, invoice)).toThrow(
      /6 dígitos/
    );
    expect(() => buildFocusNfePayload(settings, { ...invoice, dps: undefined })).toThrow(/DPS/);
    expect(() =>
      buildFocusNfePayload({ ...settings, municipalRegistration: "x".repeat(16) }, invoice)
    ).toThrow(/inscrição municipal/i);
  });
});

describe("FocusNfeInvoiceProvider — emissão", () => {
  it("POST /nfsen?ref= com Basic auth (token como usuário, senha vazia)", async () => {
    const { provider, fetchImpl } = build(() =>
      json(202, {
        status: "processando_autorizacao",
        ref: focusNfeRef(invoice.id, 1),
        protocolo: "p1",
      })
    );
    const out = await provider.issue(settings, invoice);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe(
      `https://focus.test/v2/nfsen?ref=${encodeURIComponent(focusNfeRef(invoice.id, 1))}`
    );
    expect(init!.method).toBe("POST");
    expect(headerOf(init!, "Authorization")).toBe(
      `Basic ${Buffer.from(`${TOKEN}:`).toString("base64")}`
    );
    expect(out).toEqual({
      status: "PROCESSING",
      externalId: focusNfeRef(invoice.id, 1),
      protocol: "p1",
    });
  });

  it("envia o CNPJ do Banco do Brasil apenas como tomador no POST mockado", async () => {
    const { provider, fetchImpl } = build(() =>
      json(202, { status: "processando_autorizacao", protocolo: "p1" })
    );
    await provider.issue(settings, { ...invoice, recipientDoc: BB_CNPJ_MASKED });

    // Uma única chamada, interceptada pelo mock: nenhuma rede real.
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [, init] = fetchImpl.mock.calls[0]!;
    const sent = JSON.parse(String(init!.body)) as Record<string, unknown>;
    expect(sent.cnpj_tomador).toBe(BB_CNPJ);
    expect(sent.cnpj_prestador).toBe(CNPJ);
    expect(sent).not.toHaveProperty("cpf_tomador");
  });

  it("400 vira REJECTED com a mensagem da Focus, sem externalId", async () => {
    const { provider } = build(() =>
      json(400, { codigo: "requisicao_invalida", mensagem: "O campo X é obrigatório." })
    );
    const out = await provider.issue(settings, invoice);
    expect(out.status).toBe("REJECTED");
    expect(out.externalId).toBeNull();
    expect(out.errorMessage).toMatch(/obrigatório/);
  });

  it("422 de referência já existente vira PROCESSING (o DPS existe; consultar em vez de duplicar)", async () => {
    const { provider } = build(() =>
      json(422, {
        codigo: "erro_validacao",
        mensagem: "Já existe um DPS com esta referência.",
      })
    );
    const out = await provider.issue(settings, invoice);
    expect(out.status).toBe("PROCESSING");
    expect(out.externalId).toBe(focusNfeRef(invoice.id, 1));
  });

  it("falha de rede vira AppError 502 sem vazar URL ou token", async () => {
    const { provider } = build(() => {
      throw new Error("ECONNRESET");
    });
    await expect(provider.issue(settings, invoice)).rejects.toMatchObject({
      statusCode: 502,
      message: expect.not.stringContaining(TOKEN),
    });
  });

  it("sem token não chama a rede", async () => {
    const { provider, fetchImpl } = build(() => json(202, {}));
    await expect(
      provider.issue({ ...settings, focusNfeApiToken: null }, invoice)
    ).rejects.toMatchObject({ statusCode: 400 });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("FocusNfeInvoiceProvider — consulta", () => {
  const externalId = { externalId: "ref-1" };

  it("processando_autorizacao continua PROCESSING", async () => {
    const { provider } = build(() =>
      json(200, { status: "processando_autorizacao", protocolo: "p1" })
    );
    await expect(provider.getStatus(settings, externalId)).resolves.toEqual({
      status: "PROCESSING",
      protocol: "p1",
    });
  });

  it("autorizado devolve número, DANFSe e data de emissão", async () => {
    const { provider } = build(() =>
      json(200, {
        status: "autorizado",
        numero: "74798",
        url_danfse: "https://arquivos.test/danfse.pdf",
        data_emissao: "2026-03-30T11:25:14-03:00",
      })
    );
    const out = await provider.getStatus(settings, externalId);
    expect(out.status).toBe("AUTHORIZED");
    expect(out.number).toBe("74798");
    expect(out.pdfUrl).toBe("https://arquivos.test/danfse.pdf");
    expect(out.issuedAt).toBeInstanceOf(Date);
  });

  it("cancelado vira CANCELED", async () => {
    const { provider } = build(() => json(200, { status: "cancelado", numero: "1" }));
    await expect(provider.getStatus(settings, externalId)).resolves.toMatchObject({
      status: "CANCELED",
    });
  });

  it("erro_autorizacao vira ERROR com a lista de erros", async () => {
    const { provider } = build(() =>
      json(200, {
        status: "erro_autorizacao",
        erros: [{ codigo: "E0014", mensagem: "DPS já existe" }],
      })
    );
    const out = await provider.getStatus(settings, externalId);
    expect(out.status).toBe("ERROR");
    expect(out.errorMessage).toMatch(/E0014|DPS já existe/);
  });

  it("negado vira REJECTED", async () => {
    const { provider } = build(() => json(200, { status: "negado" }));
    await expect(provider.getStatus(settings, externalId)).resolves.toMatchObject({
      status: "REJECTED",
    });
  });

  it("status não documentado falha em vez de inventar estado", async () => {
    const { provider } = build(() => json(200, { status: "estado_novo" }));
    await expect(provider.getStatus(settings, externalId)).rejects.toMatchObject({
      statusCode: 502,
    });
  });

  it("404 mantém a nota como está (erro propagado ao chamador)", async () => {
    const { provider } = build(() => json(404, { codigo: "nao_encontrado" }));
    await expect(provider.getStatus(settings, externalId)).rejects.toMatchObject({
      statusCode: 404,
    });
  });
});

describe("FocusNfeInvoiceProvider — cancelamento", () => {
  const ref = { id: "i1", externalId: "ref-1", number: "1" };

  it("DELETE /nfsen/{ref} com justificativa e status cancelado", async () => {
    const { provider, fetchImpl } = build(() => json(200, { status: "cancelado" }));
    await expect(provider.cancel(settings, ref, "Emissão em duplicidade")).resolves.toEqual({
      canceled: true,
    });
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("https://focus.test/v2/nfsen/ref-1");
    expect(init!.method).toBe("DELETE");
    expect(JSON.parse(String(init!.body))).toEqual({ justificativa: "Emissão em duplicidade" });
  });

  it("erro_cancelamento devolve canceled=false com o motivo", async () => {
    const { provider } = build(() =>
      json(200, {
        status: "erro_cancelamento",
        erros: [{ codigo: "V999", mensagem: "Fora do prazo" }],
      })
    );
    const out = await provider.cancel(settings, ref, "motivo");
    expect(out.canceled).toBe(false);
    expect(out.errorMessage).toMatch(/prazo/);
  });

  it("nota sem referência não cancela", async () => {
    const { provider, fetchImpl } = build(() => json(200, { status: "cancelado" }));
    const out = await provider.cancel(settings, { ...ref, externalId: null }, "motivo");
    expect(out.canceled).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("FocusNfeInvoiceProvider — DANFSe e conexão", () => {
  it("rejeita HTML recebido com status 200 no lugar do PDF", async () => {
    const { provider } = build((url) =>
      url.includes("/nfsen/ref-1")
        ? json(200, { status: "autorizado", url_danfse: "https://arquivos.test/d.pdf" })
        : new Response("<html>Erro</html>")
    );
    await expect(provider.fetchPdf(settings, { externalId: "ref-1" })).rejects.toThrow(
      "formato inválido"
    );
  });
  it("busca o DANFSe na URL documentada sem enviar o token da Focus ao armazenamento", async () => {
    const pdf = Buffer.from("%PDF-1.4 teste");
    const { provider, fetchImpl } = build((url) => {
      if (url.includes("/nfsen/ref-1"))
        return json(200, { status: "autorizado", url_danfse: "https://arquivos.test/d.pdf" });
      return new Response(pdf, { status: 200 });
    });
    const out = await provider.fetchPdf(settings, { externalId: "ref-1" });
    expect(out.subarray(0, 4).toString("latin1")).toBe("%PDF");
    const download = fetchImpl.mock.calls.find(([url]) =>
      String(url).startsWith("https://arquivos")
    )!;
    expect(headerOf(download[1]!, "Authorization")).toBeUndefined();
  });

  it("testa só a configuração local e diz o que NÃO foi verificado", async () => {
    const { provider, fetchImpl } = build(() => json(200, {}));
    const out = await provider.testConnection(settings);
    expect(out.ok).toBe(true);
    expect(out.message).toMatch(/NÃO foram verificados/);
    expect(fetchImpl).not.toHaveBeenCalled();
    await expect(
      provider.testConnection({ ...settings, focusNfeApiToken: null })
    ).resolves.toMatchObject({ ok: false });
  });
});

describe("resolveInvoiceProvider", () => {
  it("devolve o adaptador da Focus para FOCUS_NFE", () => {
    expect(resolveInvoiceProvider("FOCUS_NFE").kind).toBe("FOCUS_NFE");
  });
});
