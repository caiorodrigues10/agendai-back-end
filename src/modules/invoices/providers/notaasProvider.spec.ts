import { describe, it, expect, vi } from "vitest";
import {
  NotaasInvoiceProvider,
  buildEmissionBody,
  pickNumber,
  toServiceCode,
} from "./notaasProvider";
import { resolveInvoiceProvider } from "./index";
import type { ProviderInvoiceInput, ProviderSettings } from "./types";

const settings: ProviderSettings = {
  cnpj: "12345678000190",
  legalName: "Barbearia X",
  municipalRegistration: "123",
  serviceCode: "06.01",
  issRate: 2.5,
  environment: "HOMOLOGATION",
  sequenceNumber: 0,
  certificatePfxBase64: null,
  certificatePassword: null,
  notaasApiKey: "ntaas_chave_de_teste",
};

const invoice: ProviderInvoiceInput = {
  id: "11111111-2222-3333-4444-555555555555",
  recipientName: "Ana Souza",
  recipientDoc: "12345678909",
  recipientEmail: "ana@exemplo.com",
  description: "2x Corte; Barba",
  serviceValue: 100,
  issValue: 2.5,
  attempt: 1,
};

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

function build(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => handler(url, init ?? {}));
  return {
    fetchImpl,
    provider: new NotaasInvoiceProvider(fetchImpl, "https://notaas.test/api/v1/"),
  };
}

const headerOf = (init: RequestInit, name: string) =>
  (init.headers as Record<string, string>)[name];

describe("NotaasInvoiceProvider — montagem do pedido", () => {
  it("envia o código municipal ao lado do código nacional e preserva zeros", () => {
    expect(
      buildEmissionBody({ ...settings, municipalServiceCode: "001" }, invoice).servico
    ).toMatchObject({ codigo: "0601", codigoTributacaoMunicipal: "001" });
  });

  it("solicita explicitamente o XML de cancelamento", async () => {
    const { provider, fetchImpl } = build(() => new Response("<EventoCancelamento/>"));
    await expect(
      provider.fetchXml(settings, { externalId: "inv_test", type: "cancel" })
    ).resolves.toBe("<EventoCancelamento/>");
    expect(String(fetchImpl.mock.calls[0][0])).toContain("/invoices/inv_test/xml?type=cancel");
  });
  it("monta o corpo com tomador completo, código de serviço e valores", () => {
    expect(buildEmissionBody(settings, invoice)).toEqual({
      referencia: invoice.id,
      servico: { descricao: "2x Corte; Barba", codigo: "0601" },
      valores: { total: 100, aliquotaIss: 2.5 },
      tomador: { cpf: "12345678909", nome: "Ana Souza", email: "ana@exemplo.com" },
    });
  });

  it("consumidor final (sem documento) não envia tomador, evitando o 400 de tomador parcial", () => {
    const body = buildEmissionBody(settings, {
      ...invoice,
      recipientDoc: "",
      recipientEmail: null,
    });
    expect(body).not.toHaveProperty("tomador");
  });

  it("usa cnpj para documento de 14 dígitos e ignora documento inválido", () => {
    expect(
      buildEmissionBody(settings, { ...invoice, recipientDoc: "12.345.678/0001-90" }).tomador
    ).toMatchObject({
      cnpj: "12345678000190",
    });
    expect(buildEmissionBody(settings, { ...invoice, recipientDoc: "123" })).not.toHaveProperty(
      "tomador"
    );
  });

  it("aceita o código de serviço com 4 a 6 dígitos e omite o resto", () => {
    expect(toServiceCode("06.01")).toBe("0601");
    expect(toServiceCode("060101")).toBe("060101");
    expect(toServiceCode("")).toBeUndefined();
    expect(toServiceCode("1")).toBeUndefined();
  });

  it("extrai o número curto da chave de acesso de 50 posições", () => {
    const chave = `${"1".repeat(23)}0000000000123${"9".repeat(14)}`;
    expect(chave).toHaveLength(50);
    expect(pickNumber({ chNFSe: chave, numeroNfe: "idDps" })).toBe("123");
    // `numeroNfe` (idDps "NFS"+50 = 53 caracteres) e código de verificação nunca viram número:
    // sem chNFSe o resultado é null — a nota fica pendente em vez de receber um número cortado.
    expect(pickNumber({ numeroNfe: "987" })).toBeNull();
    expect(pickNumber({ numeroNfe: `${"NFS"}${"1".repeat(50)}` })).toBeNull();
    expect(pickNumber({})).toBeNull();
  });
});

describe("NotaasInvoiceProvider — emissão", () => {
  it("envia x-api-key e Idempotency-Key estável por tentativa e devolve PROCESSING com o id", async () => {
    const { provider, fetchImpl } = build(() =>
      json(202, { queued: true, invoiceId: "inv_abc123", status: "queued" })
    );
    const out = await provider.issue(settings, invoice);
    expect(out).toEqual({ status: "PROCESSING", externalId: "inv_abc123" });
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("https://notaas.test/api/v1/emitir");
    expect(init!.method).toBe("POST");
    expect(headerOf(init!, "x-api-key")).toBe("ntaas_chave_de_teste");
    expect(headerOf(init!, "Idempotency-Key")).toBe(`agendai-${invoice.id}-1`);
    expect(headerOf(init!, "Idempotency-Key")).toMatch(/^[A-Za-z0-9_.:-]{8,255}$/);
    expect(JSON.parse(String(init!.body)).valores.total).toBe(100);
  });

  it("tentativa nova gera chave nova", async () => {
    const { provider, fetchImpl } = build(() => json(202, { invoiceId: "inv_2" }));
    await provider.issue(settings, { ...invoice, attempt: 2 });
    expect(headerOf(fetchImpl.mock.calls[0]![1]!, "Idempotency-Key")).toBe(
      `agendai-${invoice.id}-2`
    );
  });

  it("400 vira REJECTED com os campos apontados pela Notaas", async () => {
    const { provider } = build(() =>
      json(400, { error: "Payload inválido", campos: { "valores.total": "obrigatório" } })
    );
    const out = await provider.issue(settings, invoice);
    expect(out.status).toBe("REJECTED");
    expect(out.errorMessage).toMatch(/valores\.total/);
  });

  it.each([
    [401, 422, /ausente ou em formato inválido/],
    [403, 422, /revogada|sem créditos/],
    [422, 422, /Configuração incompleta/],
    [429, 503, /Limite de requisições/],
    [500, 503, /indisponível/],
  ])(
    "HTTP %i é traduzido e nunca devolve 401/403 ao nosso cliente",
    async (httpStatus, ours, message) => {
      const { provider } = build(() => json(httpStatus, { error: "x" }));
      await expect(provider.issue(settings, invoice)).rejects.toMatchObject({
        statusCode: ours,
        message: expect.stringMatching(message),
      });
    }
  );

  it("limite de créditos tem mensagem própria", async () => {
    const { provider } = build(() => json(403, { error: "x", errorCode: "CREDIT_LIMIT" }));
    await expect(provider.issue(settings, invoice)).rejects.toMatchObject({
      message: expect.stringMatching(/limite mensal/),
    });
  });

  it.each(["CERT_MISSING", "CERT_EXPIRED", "CERTIFICATE_REVOKED", "HOLDER_MISMATCH"])(
    "errorCode %s vira orientação clara para o painel da Notaas, sem token/URL/detalhe interno",
    async (errorCode) => {
      const { provider } = build(() => json(422, { error: "x", errorCode }));
      const err = await provider.issue(settings, invoice).catch((e: unknown) => e);
      expect(err).toMatchObject({ statusCode: 422 });
      const message = (err as { message: string }).message;
      expect(message).toMatch(/painel da Notaas/);
      expect(message).not.toMatch(/ntaas_|platform\.notaas|https?:\/\//i);
    }
  );

  it("409 de Idempotency-Key com payload divergente tem mensagem específica (não a genérica)", async () => {
    const { provider } = build(() =>
      json(409, { error: "Conflict", errorCode: "IDEMPOTENCY_CONFLICT" })
    );
    const out = await provider.issue(settings, invoice);
    expect(out.status).toBe("REJECTED");
    expect(out.errorMessage).toMatch(/chave de idempotência/);
    expect(out.errorMessage).not.toMatch(/não aceitou a operação/);
  });

  it("falha de rede vira erro 503 (a nota pode ser reemitida com a mesma chave)", async () => {
    const { provider } = build(() => {
      throw new Error("ECONNRESET");
    });
    await expect(provider.issue(settings, invoice)).rejects.toMatchObject({ statusCode: 503 });
  });

  it("sem chave configurada não faz nenhuma chamada", async () => {
    const { provider, fetchImpl } = build(() => json(202, {}));
    await expect(
      provider.issue({ ...settings, notaasApiKey: null }, invoice)
    ).rejects.toMatchObject({ statusCode: 400 });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("resposta sem invoiceId é tratada como erro", async () => {
    const { provider } = build(() => json(202, { queued: true }));
    await expect(provider.issue(settings, invoice)).rejects.toMatchObject({ statusCode: 502 });
  });
});

describe("NotaasInvoiceProvider — andamento", () => {
  const chave = `${"1".repeat(23)}0000000000456${"9".repeat(14)}`;

  it.each(["queued", "processing", "algo-novo"])("%s continua processando", async (status) => {
    const { provider, fetchImpl } = build(() => json(200, { invoiceId: "inv_1", status }));
    expect(await provider.getStatus(settings, { externalId: "inv_1" })).toEqual({
      status: "PROCESSING",
    });
    expect(fetchImpl.mock.calls[0]![0]).toBe("https://notaas.test/api/v1/invoices/inv_1/status");
  });

  it("issued vira AUTHORIZED com número, chave e data", async () => {
    const { provider } = build(() =>
      json(200, {
        status: "issued",
        chNFSe: chave,
        emittedAt: "2026-12-15T12:00:00.000Z",
        ambiente: "producao",
      })
    );
    const out = await provider.getStatus(
      { ...settings, environment: "PRODUCTION" },
      { externalId: "inv_1" }
    );
    expect(out).toMatchObject({
      status: "AUTHORIZED",
      number: "456",
      protocol: chave,
      cancelPending: false,
    });
    expect(out.issuedAt?.toISOString()).toBe("2026-12-15T12:00:00.000Z");
  });

  it("nota de HOMOLOGAÇÃO nunca vira emitida quando a configuração é PRODUÇÃO", async () => {
    const { provider } = build(() =>
      json(200, { status: "issued", chNFSe: chave, ambiente: "homologacao" })
    );
    const out = await provider.getStatus(
      { ...settings, environment: "PRODUCTION" },
      { externalId: "inv_1" }
    );
    expect(out.status).toBe("ERROR");
    expect(out.errorMessage).toMatch(/HOMOLOGAÇÃO/);
  });

  it("validated (homologação) vira AUTHORIZED sem número", async () => {
    const { provider } = build(() => json(200, { status: "validated", ambiente: "homologacao" }));
    expect(await provider.getStatus(settings, { externalId: "inv_1" })).toMatchObject({
      status: "AUTHORIZED",
      number: null,
    });
  });

  it("error vira REJECTED com código, descrição e complemento do município", async () => {
    const { provider } = build(() =>
      json(200, {
        status: "error",
        errorCode: "E0312",
        errorMessage: "Rejeitada",
        rejection_errors: [{ Codigo: "E0312", Descricao: "CNPJ inválido", Complemento: "tomador" }],
      })
    );
    const out = await provider.getStatus(settings, { externalId: "inv_1" });
    expect(out.status).toBe("REJECTED");
    expect(out.errorMessage).toContain("CNPJ inválido");
    expect(out.errorMessage).toContain("E0312");
  });

  it("cancelling e cancelOutcome refletem o cancelamento em análise ou indeferido", async () => {
    let body: Record<string, unknown> = { status: "cancelling", chNFSe: chave };
    const { provider } = build(() => json(200, body));
    expect(await provider.getStatus(settings, { externalId: "i" })).toMatchObject({
      status: "AUTHORIZED",
      cancelPending: true,
      cancelStage: "REQUESTED",
    });
    body = { status: "issued", chNFSe: chave, cancelOutcome: "pending_analysis" };
    expect(await provider.getStatus(settings, { externalId: "i" })).toMatchObject({
      cancelPending: true,
      cancelStage: "ANALYSIS",
    });
    body = { status: "issued", chNFSe: chave, cancelOutcome: "rejected" };
    expect(await provider.getStatus(settings, { externalId: "i" })).toMatchObject({
      cancelRejected: true,
      cancelPending: false,
    });
    body = { status: "cancelled", chNFSe: chave, cancelledAt: "2026-12-10T12:00:00.000Z" };
    expect(await provider.getStatus(settings, { externalId: "i" })).toMatchObject({
      status: "CANCELED",
      canceledAt: new Date("2026-12-10T12:00:00.000Z"),
    });
  });

  it("issued sem chNFSe fica PENDENTE com aviso claro — nunca autoriza com número cortado", async () => {
    const { provider } = build(() =>
      json(200, { status: "issued", numeroNfe: `NFS${"9".repeat(50)}` })
    );
    const out = await provider.getStatus(settings, { externalId: "i" });
    expect(out.status).toBe("PROCESSING");
    expect(out.errorMessage).toMatch(/segue pendente/);
    expect(out.number).toBeUndefined();
  });
});

describe("NotaasInvoiceProvider — cancelamento", () => {
  it("envia o pedido e devolve pendente (a decisão vem depois)", async () => {
    const { provider, fetchImpl } = build(() => json(202, { invoiceId: "inv_1" }));
    const out = await provider.cancel(
      settings,
      { id: "i1", externalId: "inv_1", number: "1" },
      "Serviço lançado em duplicidade"
    );
    expect(out).toEqual({ canceled: false, pending: true });
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("https://notaas.test/api/v1/cancelar");
    expect(JSON.parse(String(init!.body))).toEqual({
      invoiceId: "inv_1",
      motivo: "Serviço lançado em duplicidade",
    });
  });

  it("valida o motivo (15–255) e a existência do id antes de chamar", async () => {
    const { provider, fetchImpl } = build(() => json(202, {}));
    await expect(
      provider.cancel(settings, { id: "i", externalId: "inv_1", number: null }, "curto")
    ).rejects.toMatchObject({ statusCode: 400 });
    await expect(
      provider.cancel(
        settings,
        { id: "i", externalId: null, number: null },
        "motivo com mais de quinze"
      )
    ).rejects.toMatchObject({ statusCode: 422 });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("NotaasInvoiceProvider — documentos", () => {
  it("entrega o PDF direto", async () => {
    const { provider } = build(() => new Response("%PDF-1.7 conteudo", { status: 200 }));
    expect((await provider.fetchPdf(settings, { externalId: "inv_1" })).toString()).toContain(
      "%PDF"
    );
  });

  it("segue o 302 para o CDN SEM reenviar a x-api-key", async () => {
    const { provider, fetchImpl } = build((url) =>
      url.includes("platform") || url.startsWith("https://notaas.test")
        ? new Response(null, {
            status: 302,
            headers: { location: "https://cdn.exemplo.com/nota.xml" },
          })
        : new Response("<NFSe/>", { status: 200 })
    );
    expect(await provider.fetchXml(settings, { externalId: "inv_1" })).toBe("<NFSe/>");
    const [cdnUrl, cdnInit] = fetchImpl.mock.calls[1]!;
    expect(cdnUrl).toBe("https://cdn.exemplo.com/nota.xml");
    expect(cdnInit!.headers).toBeUndefined();
  });

  it("recusa redirecionamento para http puro", async () => {
    const { provider } = build(
      () => new Response(null, { status: 302, headers: { location: "http://cdn.exemplo.com/x" } })
    );
    await expect(provider.fetchXml(settings, { externalId: "inv_1" })).rejects.toMatchObject({
      statusCode: 502,
    });
  });

  it("409 (nota ainda não emitida) vira erro legível", async () => {
    const { provider } = build(() => json(409, { error: "Nota ainda não emitida" }));
    await expect(provider.fetchPdf(settings, { externalId: "inv_1" })).rejects.toMatchObject({
      message: expect.stringContaining("ainda não emitida"),
    });
  });
});

describe("NotaasInvoiceProvider — teste de conexão (dryRun)", () => {
  it("envia dryRun e informa sucesso sem emitir", async () => {
    const { provider, fetchImpl } = build(() =>
      json(200, { dryRun: true, ambiente: "homologacao" })
    );
    const out = await provider.testConnection(settings);
    expect(out.ok).toBe(true);
    expect(JSON.parse(String(fetchImpl.mock.calls[0]![1]!.body)).dryRun).toBe(true);
  });

  it("devolve ok=false com o motivo (chave inválida, rede, projeto de homologação em produção)", async () => {
    expect(
      (await build(() => json(401, { error: "x" })).provider.testConnection(settings)).ok
    ).toBe(false);
    expect(
      (
        await build(() => {
          throw new Error("rede");
        }).provider.testConnection(settings)
      ).ok
    ).toBe(false);
    const prod = await build(() => json(200, { ambiente: "homologacao" })).provider.testConnection({
      ...settings,
      environment: "PRODUCTION",
    });
    expect(prod.ok).toBe(false);
    expect(prod.message).toMatch(/HOMOLOGAÇÃO/);
  });
});

describe("resolveInvoiceProvider", () => {
  it("devolve o adaptador real da Notaas, não mais o stub", () => {
    const provider = resolveInvoiceProvider("NOTAAS");
    expect(provider.kind).toBe("NOTAAS");
    expect(typeof provider.getStatus).toBe("function");
  });
});
