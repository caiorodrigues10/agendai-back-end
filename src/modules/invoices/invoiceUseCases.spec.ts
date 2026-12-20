import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  InvoiceUseCases,
  CANCEL_ANALYSIS_NOTICE,
  startOfMonthBrt,
  toInvoiceDto,
  toSettingsDto,
} from "./invoiceUseCases";
import type { InvoiceRepository } from "./invoiceRepository";
import type { ResendChannels } from "./invoiceResendChannels";
import { buildSimplePdf } from "./minimalPdf";
import {
  issueInvoiceSchema,
  fiscalSettingsSchema,
  normalizeBrazilPhone,
  resendEmailSchema,
  resendWhatsAppSchema,
} from "./invoiceSchema";
import { createTestPfx } from "./certificateTestUtils";
import { encrypt } from "@/shared/utils/encryption";
import { AppError } from "@/shared/errors/AppError";

vi.mock("./fiscalAdmin", () => ({ verifyProject: vi.fn().mockResolvedValue("p1") }));
vi.mock("@/libs/prismaClient", () => ({ prisma: {} }));

process.env.INTEGRATION_ENCRYPTION_KEY = "a".repeat(64);

function encryptForTest(plain: string): string {
  return encrypt(plain);
}

const settings = {
  id: "s1",
  barbershopId: "b1",
  enabled: true,
  provider: "SIMULATED",
  environment: "HOMOLOGATION",
  cnpj: "12345678000195",
  legalName: "Loja",
  municipalRegistration: null,
  serviceCode: "1.01",
  taxRegime: "MEI",
  city: "São Paulo",
  state: "SP",
  issRate: 5,
  nextNumber: 2,
  certificateEnc: null,
  certificatePasswordEnc: null,
  certificateFileName: null,
  certificateUploadedAt: null,
  certificateExpiresAt: null,
  notaasApiKeyEnc: null,
  createdAt: new Date(),
  updatedAt: new Date(),
};

function makeInvoice(over: Record<string, unknown> = {}) {
  return {
    id: "i1",
    barbershopId: "b1",
    appointmentId: null,
    number: null,
    externalId: null,
    protocol: null,
    status: "PROCESSING",
    recipientName: "Ana",
    recipientDoc: "12345678901",
    recipientEmail: null,
    description: "Corte",
    items: null,
    serviceValue: 100,
    issValue: 5,
    xmlContent: null,
    pdfUrl: null,
    idempotencyKey: null,
    errorMessage: null,
    issuedAt: null,
    canceledAt: null,
    cancelReason: null,
    cancelRequestedAt: null,
    providerAttempt: 1,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...over,
  };
}

const issueInput = {
  customerName: "Ana",
  customerDocument: "12345678901",
  customerEmail: null,
  items: [{ description: "Corte", quantity: 1, unitAmountCents: 10000 }],
};

describe("InvoiceUseCases", () => {
  let repo: Record<string, ReturnType<typeof vi.fn>>;
  let channels: Record<string, ReturnType<typeof vi.fn>>;
  let uc: InvoiceUseCases;

  beforeEach(() => {
    repo = {
      getSettings: vi.fn().mockResolvedValue(settings),
      upsertSettings: vi.fn().mockImplementation(async (_b, d) => ({ ...settings, ...d })),
      reserveNumber: vi.fn().mockResolvedValue(1),
      create: vi.fn().mockImplementation(async (d) => makeInvoice(d)),
      update: vi.fn().mockImplementation(async (_id, d) => makeInvoice(d)),
      findById: vi.fn(),
      findByIdempotencyKey: vi.fn().mockResolvedValue(null),
      saveCertificate: vi.fn().mockImplementation(async (_b, d) => ({ ...settings, ...d })),
      setCertificateExpiresAt: vi.fn().mockImplementation(async (_b, d) => ({
        ...settings,
        certificateExpiresAt: d,
      })),
      list: vi.fn().mockResolvedValue({ records: [], total: 0 }),
      summary: vi.fn().mockResolvedValue({
        issuedMonthValue: 250.5,
        issuedMonthCount: 3,
        pendingCount: 1,
        rejectedCount: 2,
      }),
      findAppointmentPhones: vi.fn().mockResolvedValue(new Map<string, string>()),
      getShopName: vi.fn().mockResolvedValue("Barbearia Central"),
      reserveResend: vi.fn().mockResolvedValue(true),
    };
    channels = {
      sendEmail: vi.fn().mockResolvedValue({ ok: true }),
      requireWhatsAppInstance: vi.fn().mockResolvedValue("shop-b1"),
      sendWhatsApp: vi.fn().mockResolvedValue({ ok: true }),
      fetchPdf: vi.fn(),
    };
    uc = new InvoiceUseCases(
      repo as unknown as InvoiceRepository,
      undefined,
      channels as unknown as ResendChannels
    );
  });

  it("emite nota ISSUED com número, total em centavos e ISS calculado", async () => {
    const out = await uc.issue("b1", {
      ...issueInput,
      items: [{ description: "Corte", quantity: 2, unitAmountCents: 5000 }],
    });
    const created = repo.create.mock.calls[0][0];
    expect(created.serviceValue).toBe(100);
    expect(created.issValue).toBe(5);
    expect(created.description).toBe("2x Corte");
    expect(out.status).toBe("ISSUED");
    expect(out.number).toBe("000001");
    expect(out.totalCents).toBe(10000);
    expect(out.xmlUrl).toBe("/api/invoices/i1/xml");
  });

  it("aceita consumidor final (sem documento)", async () => {
    await uc.issue("b1", { ...issueInput, customerDocument: null });
    expect(repo.create.mock.calls[0][0].recipientDoc).toBeNull();
  });

  it("é idempotente quando a chave já existe", async () => {
    repo.findByIdempotencyKey.mockResolvedValue(makeInvoice({ status: "AUTHORIZED" }));
    const out = await uc.issue("b1", issueInput, "chave-123456");
    expect(repo.create).not.toHaveBeenCalled();
    expect(out.status).toBe("ISSUED");
  });

  it("devolve a nota existente se o insert perder a corrida da chave única", async () => {
    repo.create.mockRejectedValue({ code: "P2002" });
    repo.findByIdempotencyKey
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(makeInvoice({ status: "PROCESSING" }));
    const out = await uc.issue("b1", issueInput, "chave-123456");
    expect(out.id).toBe("i1");
  });

  it("recusa emitir sem configuração ou com emissão desativada", async () => {
    repo.getSettings.mockResolvedValue(null);
    await expect(uc.issue("b1", issueInput)).rejects.toMatchObject({ statusCode: 400 });
    repo.getSettings.mockResolvedValue({ ...settings, enabled: false });
    await expect(uc.issue("b1", issueInput)).rejects.toMatchObject({ statusCode: 400 });
  });

  it("Notaas sem chave configurada não emite", async () => {
    repo.getSettings.mockResolvedValue({ ...settings, provider: "NOTAAS" });
    await expect(uc.issue("b1", issueInput)).rejects.toMatchObject({ statusCode: 400 });
    expect(repo.create).not.toHaveBeenCalled();
  });

  it("só cancela notas emitidas", async () => {
    repo.findById.mockResolvedValue(makeInvoice({ status: "ERROR" }));
    await expect(uc.cancel("b1", "i1", "motivo com mais de quinze")).rejects.toMatchObject({
      statusCode: 400,
    });
    repo.findById.mockResolvedValue(makeInvoice({ status: "AUTHORIZED", number: "000001" }));
    const out = await uc.cancel("b1", "i1", "motivo com mais de quinze");
    expect(out.status).toBe("CANCELED");
  });

  it("reemite nota com erro e recusa reemitir nota emitida", async () => {
    repo.findById.mockResolvedValue(makeInvoice({ status: "ERROR" }));
    const out = await uc.reissue("b1", "i1");
    expect(out.status).toBe("ISSUED");
    repo.findById.mockResolvedValue(makeInvoice({ status: "AUTHORIZED" }));
    await expect(uc.reissue("b1", "i1")).rejects.toMatchObject({ statusCode: 400 });
  });

  it("reenvio recusa nota que não está emitida (409) e nota de outro salão (404)", async () => {
    repo.findById.mockResolvedValue(makeInvoice({ status: "PROCESSING" }));
    await expect(uc.resend("b1", "i1", "EMAIL")).rejects.toMatchObject({ statusCode: 409 });
    repo.findById.mockResolvedValue(makeInvoice({ status: "CANCELED" }));
    await expect(uc.resend("b1", "i1", "WHATSAPP")).rejects.toMatchObject({ statusCode: 409 });
    repo.findById.mockResolvedValue(null);
    await expect(uc.resend("b1", "i1", "EMAIL")).rejects.toMatchObject({ statusCode: 404 });
    expect(channels.sendEmail).not.toHaveBeenCalled();
  });

  it("reenvio por e-mail usa o e-mail do cliente, anexa o PDF e marca a nota simulada", async () => {
    repo.findById.mockResolvedValue(
      makeInvoice({
        status: "AUTHORIZED",
        number: "000001",
        recipientEmail: "Ana@Exemplo.com",
      })
    );

    const out = await uc.resend("b1", "i1", "EMAIL");

    expect(out).toEqual({ channel: "EMAIL", to: "ana@exemplo.com" });
    expect(repo.reserveResend).toHaveBeenCalledWith("b1", "i1", "EMAIL");
    const input = channels.sendEmail.mock.calls[0][0];
    expect(input.to).toBe("ana@exemplo.com");
    expect(input.template).toBe("invoice_resent");
    expect(input.subject).toMatch(/SIMULADA/);
    expect(input.subject).toMatch(/sem valor fiscal/i);
    expect(input.html).toMatch(/sem valor fiscal/i);
    expect(input.attachments).toHaveLength(1);
    const attached = Buffer.from(input.attachments[0].contentBase64, "base64").toString("latin1");
    expect(attached.startsWith("%PDF")).toBe(true);
    expect(attached).toMatch(/SEM VALOR FISCAL/);
    expect(input.attachments[0].filename).toBe("nfse-000001.pdf");
  });

  it("reenvio por WhatsApp usa o telefone do agendamento e envia o PDF como documento", async () => {
    repo.findById.mockResolvedValue(
      makeInvoice({ status: "AUTHORIZED", number: "000001", appointmentId: "a1" })
    );
    repo.findAppointmentPhones.mockResolvedValue(new Map([["a1", "(11) 99999-8888"]]));

    const out = await uc.resend("b1", "i1", "WHATSAPP");

    expect(out).toEqual({ channel: "WHATSAPP", to: "5511999998888" });
    expect(channels.requireWhatsAppInstance).toHaveBeenCalledWith("b1");
    const payload = channels.sendWhatsApp.mock.calls[0][0];
    expect(payload.instanceName).toBe("shop-b1");
    expect(payload.phone).toBe("5511999998888");
    expect(payload.fileName).toBe("nfse-000001.pdf");
    expect(payload.caption).toMatch(/sem valor fiscal/i);
    expect(Buffer.isBuffer(payload.pdf)).toBe(true);
    expect(repo.reserveResend).toHaveBeenCalledWith("b1", "i1", "WHATSAPP");
  });

  it("formata a emissão na legenda em Brasília sem vírgula", async () => {
    repo.findById.mockResolvedValue(
      makeInvoice({
        status: "AUTHORIZED",
        number: "000042",
        issuedAt: new Date("2026-12-22T12:30:00Z"),
        appointmentId: "a1",
      })
    );
    repo.findAppointmentPhones.mockResolvedValue(new Map([["a1", "(11) 99999-8888"]]));
    await uc.resend("b1", "i1", "WHATSAPP");
    const caption = channels.sendWhatsApp.mock.calls[0][0].caption;
    expect(caption).toContain("Nota fiscal nº 000042 — sem valor fiscal.");
    expect(caption).toContain("Emissão: 22/12/2026 09:30");
    expect(caption).not.toContain("22/12/2026, 09:30");
  });

  it("destinatário inválido no corpo é recusado antes de enviar", async () => {
    repo.findById.mockResolvedValue(
      makeInvoice({ status: "AUTHORIZED", recipientEmail: "a@b.com" })
    );

    await expect(uc.resend("b1", "i1", "EMAIL", "não-é-email")).rejects.toMatchObject({
      statusCode: 400,
    });
    await expect(uc.resend("b1", "i1", "WHATSAPP", "123")).rejects.toMatchObject({
      statusCode: 400,
    });
    expect(channels.sendEmail).not.toHaveBeenCalled();
    expect(channels.sendWhatsApp).not.toHaveBeenCalled();
  });

  it("sem destinatário padrão pede o dado no corpo (400)", async () => {
    repo.findById.mockResolvedValue(makeInvoice({ status: "AUTHORIZED", recipientEmail: null }));

    await expect(uc.resend("b1", "i1", "EMAIL")).rejects.toMatchObject({
      statusCode: 400,
      message: expect.stringMatching(/Informe o e-mail/),
    });
    await expect(uc.resend("b1", "i1", "WHATSAPP")).rejects.toMatchObject({
      statusCode: 400,
      message: expect.stringMatching(/Informe o telefone/),
    });
  });

  it("limite de reenvios por nota e canal vira 429 amigável", async () => {
    repo.findById.mockResolvedValue(
      makeInvoice({ status: "AUTHORIZED", recipientEmail: "a@b.com" })
    );
    repo.reserveResend.mockResolvedValue(false);

    await expect(uc.resend("b1", "i1", "EMAIL")).rejects.toMatchObject({
      statusCode: 429,
      message: expect.stringMatching(/Limite de reenvios atingido/),
    });
    expect(channels.sendEmail).not.toHaveBeenCalled();
  });

  it("falha do provedor de envio vira 502 sem vazar o detalhe interno", async () => {
    repo.findById.mockResolvedValue(
      makeInvoice({ status: "AUTHORIZED", recipientEmail: "a@b.com" })
    );

    channels.sendEmail.mockResolvedValueOnce({ ok: false, error: "Resend 500 interno" });
    await expect(uc.resend("b1", "i1", "EMAIL")).rejects.toMatchObject({
      statusCode: 502,
      message: expect.stringMatching(/Não foi possível enviar o e-mail/),
    });

    channels.sendEmail.mockRejectedValueOnce(new Error("detalhe-secreto-do-provedor"));
    await expect(uc.resend("b1", "i1", "EMAIL")).rejects.toMatchObject({
      statusCode: 502,
      message: expect.not.stringMatching(/detalhe-secreto-do-provedor/),
    });
  });

  it("WhatsApp do salão não conectado responde 409 e não consome a vaga do limite", async () => {
    repo.findById.mockResolvedValue(makeInvoice({ status: "AUTHORIZED", appointmentId: "a1" }));
    repo.findAppointmentPhones.mockResolvedValue(new Map([["a1", "11999998888"]]));
    channels.requireWhatsAppInstance.mockRejectedValue(
      new AppError("Conecte o WhatsApp do salão em Configurações para enviar mensagens.", 409)
    );

    await expect(uc.resend("b1", "i1", "WHATSAPP")).rejects.toMatchObject({ statusCode: 409 });
    expect(repo.reserveResend).not.toHaveBeenCalled();
    expect(channels.sendWhatsApp).not.toHaveBeenCalled();
  });

  it("legenda do WhatsApp completa: salão, cliente, número, serviço, valor, emissão, competência e protocolo", async () => {
    repo.findById.mockResolvedValue(
      makeInvoice({
        status: "AUTHORIZED",
        number: "000042",
        externalId: "inv_1",
        pdfUrl: "https://pdf.example/nota.pdf",
        protocol: "987654",
        appointmentId: "a1",
        // Nunca aparece na mensagem.
        recipientDoc: "12345678901",
        description: "Corte de cabelo",
        serviceValue: 40,
        // 12:30 UTC = 09:30 em America/Sao_Paulo.
        issuedAt: new Date("2026-12-22T12:30:00Z"),
        competence: "2026-12",
        fiscalSnapshot: { provider: "NOTAAS", environment: "PRODUCTION" },
      })
    );
    repo.findAppointmentPhones.mockResolvedValue(new Map([["a1", "(11) 99999-8888"]]));
    channels.fetchPdf.mockResolvedValue(Buffer.from("%PDF-1.4 oficial"));

    await uc.resend("b1", "i1", "WHATSAPP");

    const caption = channels.sendWhatsApp.mock.calls[0][0].caption as string;
    expect(caption).toContain("Barbearia Central");
    expect(caption).toContain("Nota fiscal nº 000042");
    expect(caption).toContain("Cliente: Ana");
    expect(caption).toContain("Serviço: Corte de cabelo");
    expect(caption).toMatch(/Valor: R\$ 40,00/);
    expect(caption).toMatch(/Emissão: 22\/12\/2026,? 09:30/);
    expect(caption).toContain("Competência: 2026-12");
    expect(caption).toContain("Protocolo: 987654");
    expect(caption).toContain("PDF da nota em anexo");
    expect(caption).not.toContain("12345678901");
    expect(caption).not.toMatch(/sem valor fiscal/i);
  });

  it("legenda omite campos vazios e marca nota simulada como sem valor fiscal", async () => {
    repo.findById.mockResolvedValue(
      makeInvoice({
        status: "AUTHORIZED",
        appointmentId: "a1",
        recipientDoc: "12345678901",
        description: "",
        issuedAt: null,
        number: null,
        protocol: null,
        competence: null,
      })
    );
    repo.findAppointmentPhones.mockResolvedValue(new Map([["a1", "11999998888"]]));

    await uc.resend("b1", "i1", "WHATSAPP");

    const caption = channels.sendWhatsApp.mock.calls[0][0].caption as string;
    expect(caption).toContain("Nota fiscal — sem valor fiscal.");
    expect(caption).toContain("Cliente: Ana");
    expect(caption).toContain("PDF da nota em anexo");
    expect(caption).not.toMatch(/Protocolo:/);
    expect(caption).not.toMatch(/Competência:/);
    expect(caption).not.toMatch(/Emissão:/);
    expect(caption).not.toMatch(/Serviço:/);
    expect(caption).not.toContain("12345678901");
  });

  it("envio automático não consome o limite de reenvio e grava SENT na nota", async () => {
    repo.findById.mockResolvedValue(
      makeInvoice({ status: "AUTHORIZED", number: "000001", recipientEmail: "a@b.com" })
    );

    const out = await uc.autoResend("b1", "i1", "EMAIL");

    expect(out).toEqual({ channel: "EMAIL", sent: true, to: "a@b.com" });
    expect(repo.reserveResend).not.toHaveBeenCalled();
    expect(channels.sendEmail).toHaveBeenCalledTimes(1);
    expect(repo.update).toHaveBeenCalledWith(
      "i1",
      expect.objectContaining({
        autoDelivery: expect.objectContaining({
          EMAIL: expect.objectContaining({ status: "SENT" }),
        }),
      })
    );
  });

  it("não duplica mensagem já confirmada como SENT em nova tentativa", async () => {
    repo.findById.mockResolvedValue(
      makeInvoice({
        status: "AUTHORIZED",
        recipientEmail: "a@b.com",
        autoDelivery: { EMAIL: { status: "SENT", updatedAt: "2026-12-22T12:00:00Z" } },
      })
    );

    const out = await uc.autoResend("b1", "i1", "EMAIL");

    expect(out).toEqual({ channel: "EMAIL", sent: false });
    expect(channels.sendEmail).not.toHaveBeenCalled();
    expect(repo.reserveResend).not.toHaveBeenCalled();
    expect(repo.update).not.toHaveBeenCalled();
  });

  it("falha do envio automático propaga para o worker tentar de novo (sem gravar SENT)", async () => {
    repo.findById.mockResolvedValue(
      makeInvoice({ status: "AUTHORIZED", recipientEmail: "a@b.com" })
    );
    channels.sendEmail.mockResolvedValueOnce({ ok: false });

    await expect(uc.autoResend("b1", "i1", "EMAIL")).rejects.toMatchObject({ statusCode: 502 });
    expect(repo.reserveResend).not.toHaveBeenCalled();
    expect(repo.update).not.toHaveBeenCalled();
  });

  it("nota fora de circulação com envio pendente limpa o PENDING sem enviar", async () => {
    repo.findById.mockResolvedValue(
      makeInvoice({
        status: "CANCELED",
        recipientEmail: "a@b.com",
        autoDelivery: { EMAIL: { status: "PENDING" } },
      })
    );

    const out = await uc.autoResend("b1", "i1", "EMAIL");

    expect(out).toEqual({ channel: "EMAIL", sent: false });
    expect(channels.sendEmail).not.toHaveBeenCalled();
    expect(repo.update).toHaveBeenCalledWith("i1", expect.objectContaining({ autoDelivery: {} }));
  });

  it("listagem devolve items/total/pageSize/summary em centavos e traduz status e datas", async () => {
    repo.list.mockResolvedValue({ records: [makeInvoice({ status: "AUTHORIZED" })], total: 41 });
    const out = await uc.list("b1", {
      page: 2,
      pageSize: 20,
      status: "REJECTED",
      from: "2026-12-01",
      to: "2026-12-15",
    });
    const filters = repo.list.mock.calls[0][1];
    expect(filters.statuses).toEqual(["REJECTED", "ERROR"]);
    expect(filters.skip).toBe(20);
    expect(filters.createdFrom.toISOString()).toBe("2026-12-01T03:00:00.000Z");
    expect(filters.createdTo.toISOString()).toBe("2026-12-16T02:59:59.999Z");
    expect(out.items[0].status).toBe("ISSUED");
    expect(out).toMatchObject({ total: 41, page: 2, pageSize: 20 });
    expect(out.summary).toEqual({
      issuedMonthCents: 25050,
      issuedMonthCount: 3,
      pendingCount: 1,
      rejectedCount: 2,
    });
  });

  it("404 para nota de outro salão/inexistente", async () => {
    repo.findById.mockResolvedValue(null);
    await expect(uc.get("b1", "x")).rejects.toMatchObject({ statusCode: 404 });
  });

  it("busca e guarda o XML de cancelamento separado do XML de emissão", async () => {
    repo.findById.mockResolvedValue(
      makeInvoice({
        status: "CANCELED",
        externalId: "inv-teste",
        xmlContent: "<NFSe/>",
      })
    );
    const fetchXml = vi.fn().mockResolvedValue("<EventoCancelamento/>");
    const useCases = new InvoiceUseCases(repo as unknown as InvoiceRepository, () => ({
      kind: "NOTAAS",
      issue: vi.fn(),
      cancel: vi.fn(),
      fetchXml,
    }));
    await expect(useCases.getXml("b1", "i1", "cancel")).resolves.toBe("<EventoCancelamento/>");
    expect(fetchXml).toHaveBeenCalledWith(expect.anything(), {
      externalId: "inv-teste",
      type: "cancel",
    });
    expect(repo.update).toHaveBeenCalledWith("i1", {
      cancellationXmlContent: "<EventoCancelamento/>",
    });
    await expect(useCases.getXml("b1", "i1")).resolves.toBe("<NFSe/>");
  });

  it("valida o certificado: extensão, conteúdo, senha e validade antes de gravar", async () => {
    const pfx = createTestPfx({ password: "senha-ok", algorithm: "3des", cnpj: settings.cnpj });
    const upload = (filename: string, buffer: Buffer, password: string) =>
      uc.uploadCertificate("b1", { filename, buffer }, password);

    await expect(upload("a.txt", Buffer.from("x"), "senha-ok")).rejects.toMatchObject({
      statusCode: 400,
    });
    await expect(upload("a.pfx", Buffer.from("nao e pfx"), "senha-ok")).rejects.toMatchObject({
      statusCode: 400,
      message: expect.stringMatching(/não é um certificado/i),
    });
    await expect(upload("a.pfx", pfx, "senha-errada")).rejects.toMatchObject({
      statusCode: 400,
      message: expect.stringMatching(/senha/i),
    });
    const vencido = createTestPfx({
      password: "senha-ok",
      notBefore: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000),
      notAfter: new Date(Date.now() - 24 * 60 * 60 * 1000),
    });
    await expect(upload("a.pfx", vencido, "senha-ok")).rejects.toMatchObject({
      statusCode: 400,
      message: expect.stringMatching(/vencido em \d{2}\/\d{2}\/\d{4}/),
    });
    // Nada foi gravado nas recusas acima.
    await expect(
      upload(
        "outro.pfx",
        createTestPfx({
          password: "senha-ok",
          cnpj: "11222333000181",
        }),
        "senha-ok"
      )
    ).rejects.toMatchObject({ statusCode: 400, message: expect.stringContaining("CNPJ") });
    expect(repo.saveCertificate).not.toHaveBeenCalled();

    const out = await upload("a.pfx", pfx, "senha-ok");
    expect(out).not.toHaveProperty("certificateEnc");
    expect(out).not.toHaveProperty("certificatePasswordEnc");
    expect(out.certificateUploaded).toBe(true);
    expect(out.certificateExpiresAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    const saved = repo.saveCertificate.mock.calls[0][1];
    expect(saved.certificateEnc).not.toContain("eA=="); // não é base64 puro
    expect(saved.certificateExpiresAt).toBeInstanceOf(Date);
  });

  it("calcula e grava a validade de certificado salvo sem data na primeira leitura", async () => {
    const pfx = createTestPfx({ password: "senha-ok", algorithm: "aes256" });
    repo.getSettings.mockResolvedValue({
      ...settings,
      certificateEnc: encrypt(pfx.toString("base64")),
      certificatePasswordEnc: encrypt("senha-ok"),
      certificateExpiresAt: null,
    });
    const out = await uc.getSettings("b1");
    expect(repo.setCertificateExpiresAt).toHaveBeenCalledTimes(1);
    expect(out.certificateExpiresAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(new Date(out.certificateExpiresAt as string).getTime()).toBeGreaterThan(Date.now());
  });

  it("certificado vencido salvo devolve a data na primeira leitura (não null) e grava", async () => {
    const vencido = createTestPfx({
      password: "senha-ok",
      algorithm: "3des",
      notBefore: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000),
      notAfter: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000),
    });
    repo.getSettings.mockResolvedValue({
      ...settings,
      certificateEnc: encrypt(vencido.toString("base64")),
      certificatePasswordEnc: encrypt("senha-ok"),
      certificateExpiresAt: null,
    });
    const out = await uc.getSettings("b1");
    // O backfill lê a validade mesmo de certificado já vencido: a tela é quem avisa.
    expect(repo.setCertificateExpiresAt).toHaveBeenCalledTimes(1);
    expect(out.certificateExpiresAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    const dtoDate = new Date(out.certificateExpiresAt as string);
    expect(dtoDate.getTime()).toBeLessThan(Date.now());
    const savedDate = repo.setCertificateExpiresAt.mock.calls[0][1] as Date;
    expect(savedDate.toISOString()).toBe(dtoDate.toISOString());
  });

  it("certificado ilegível salvo devolve null sem quebrar a leitura", async () => {
    repo.getSettings.mockResolvedValue({
      ...settings,
      certificateEnc: encrypt(Buffer.from("lixo").toString("base64")),
      certificatePasswordEnc: encrypt("senha-ok"),
      certificateExpiresAt: null,
    });
    const out = await uc.getSettings("b1");
    expect(out.certificateExpiresAt).toBeNull();
    expect(repo.setCertificateExpiresAt).not.toHaveBeenCalled();
    expect(out.cnpj).toBe("12345678000195");
  });

  it("salva configuração fiscal nova com emissão ativa e provedor simulado", async () => {
    repo.getSettings.mockResolvedValue(null);
    const out = await uc.updateSettings(
      "b1",
      fiscalSettingsSchema.parse({
        legalName: "Barbearia X",
        cnpj: "12.345.678/0001-95",
        municipalRegistration: "123",
        taxRegime: "MEI",
        serviceCode: "06.01",
        issRate: 2.5,
        city: "Diadema",
        state: "sp",
      })
    );
    const saved = repo.upsertSettings.mock.calls[0][1];
    expect(saved).toMatchObject({
      enabled: true,
      provider: "SIMULATED",
      cnpj: "12345678000195",
      state: "SP",
    });
    expect(out.integrationStatus).toBe("ACTIVE");
  });
});

describe("InvoiceUseCases com a Notaas", () => {
  const notaasSettings = {
    ...settings,
    projectId: "p1",
    serviceCode: "0601",
    cnpj: "12345678000195",
    provider: "NOTAAS",
    notaasApiKeyEnc: encryptForTest("ntaas_chave_de_teste"),
  };
  let repo: Record<string, ReturnType<typeof vi.fn>>;
  let provider: Record<string, ReturnType<typeof vi.fn>>;
  let channels: Record<string, ReturnType<typeof vi.fn>>;
  let uc: InvoiceUseCases;

  beforeEach(() => {
    provider = {
      issue: vi.fn().mockResolvedValue({ status: "PROCESSING", externalId: "inv_abc123" }),
      getStatus: vi.fn(),
      cancel: vi.fn().mockResolvedValue({ canceled: false, pending: true }),
      fetchXml: vi.fn().mockResolvedValue("<xml/>"),
      fetchPdf: vi.fn().mockResolvedValue(Buffer.from("%PDF-real")),
    };
    channels = {
      sendEmail: vi.fn().mockResolvedValue({ ok: true }),
      requireWhatsAppInstance: vi.fn().mockResolvedValue("shop-b1"),
      sendWhatsApp: vi.fn().mockResolvedValue({ ok: true }),
      fetchPdf: vi.fn(),
    };
    repo = {
      getSettings: vi.fn().mockResolvedValue(notaasSettings),
      reserveNumber: vi.fn(),
      create: vi.fn().mockImplementation(async (d) => makeInvoice(d)),
      update: vi.fn().mockImplementation(async (id, d) => makeInvoice({ id, ...d })),
      findById: vi.fn(),
      findByIdempotencyKey: vi.fn().mockResolvedValue(null),
      list: vi.fn().mockResolvedValue({ records: [], total: 0 }),
      summary: vi.fn().mockResolvedValue({
        issuedMonthValue: 0,
        issuedMonthCount: 0,
        pendingCount: 0,
        rejectedCount: 0,
      }),
      findAppointmentPhones: vi.fn().mockResolvedValue(new Map<string, string>()),
      getShopName: vi.fn().mockResolvedValue("Barbearia Central"),
      reserveResend: vi.fn().mockResolvedValue(true),
    };
    uc = new InvoiceUseCases(
      repo as unknown as InvoiceRepository,
      () => provider as never,
      channels as unknown as ResendChannels
    );
  });

  /** A nota "no banco": findById a devolve e update aplica as mudanças sobre ela. */
  const found = (invoice: ReturnType<typeof makeInvoice>) => {
    repo.findById.mockResolvedValue(invoice);
    repo.update.mockImplementation(async (_id, d) => ({ ...invoice, ...d }));
  };

  const queued = (over: Record<string, unknown> = {}) =>
    makeInvoice({ status: "PROCESSING", externalId: "inv_abc123", ...over });

  it("emite na Notaas: fica PROCESSING com o id do provedor, sem reservar número sequencial", async () => {
    const out = await uc.issue("b1", issueInput);
    expect(provider.issue).not.toHaveBeenCalled();
    found(makeInvoice(repo.create.mock.calls[0][0]));
    await uc.processIssue("b1", "i1", 1);
    expect(repo.reserveNumber).not.toHaveBeenCalled();
    expect(provider.issue.mock.calls[0][0].notaasApiKey).toBe("ntaas_chave_de_teste");
    expect(provider.issue.mock.calls[0][1].attempt).toBe(1);
    expect(repo.update.mock.calls[0][1]).toMatchObject({
      status: "PROCESSING",
      externalId: "inv_abc123",
    });
    expect(out.status).toBe("PROCESSING");
  });

  const expiredCert = () => new Date(Date.now() - 24 * 60 * 60 * 1000);

  it("emissão bloqueada com certificado local vencido, orientando renovar no painel da Notaas", async () => {
    repo.getSettings.mockResolvedValue({
      ...notaasSettings,
      certificateExpiresAt: expiredCert(),
    });
    await expect(uc.issue("b1", issueInput)).rejects.toMatchObject({
      statusCode: 400,
      message: expect.stringMatching(/Renove o certificado no painel da Notaas/),
    });
    expect(repo.create).not.toHaveBeenCalled();
    expect(provider.issue).not.toHaveBeenCalled();
  });

  it("sem data de validade local ou com certificado futuro, a emissão segue liberada", async () => {
    await uc.issue("b1", issueInput);
    expect(repo.create).toHaveBeenCalledTimes(1);

    repo.getSettings.mockResolvedValue({
      ...notaasSettings,
      certificateExpiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    });
    await uc.issue("b1", issueInput);
    expect(repo.create).toHaveBeenCalledTimes(2);
  });

  it("reemitir nota com erro é bloqueada com certificado vencido (sem mudar o estado da nota)", async () => {
    found(makeInvoice({ status: "ERROR", externalId: "inv_abc123" }));
    repo.getSettings.mockResolvedValue({ ...notaasSettings, certificateExpiresAt: expiredCert() });
    await expect(uc.reissue("b1", "i1")).rejects.toMatchObject({
      statusCode: 400,
      message: expect.stringMatching(/Renove o certificado no painel da Notaas/),
    });
    expect(provider.issue).not.toHaveBeenCalled();
    expect(repo.update).not.toHaveBeenCalled();
  });

  it("sincronizar nota na fila com certificado vencido não é bloqueado (só a emissão exige)", async () => {
    found(queued());
    repo.getSettings.mockResolvedValue({ ...notaasSettings, certificateExpiresAt: expiredCert() });
    provider.getStatus.mockResolvedValue({ status: "PROCESSING" });
    await expect(uc.reissue("b1", "i1")).resolves.toBeTruthy();
    expect(provider.issue).not.toHaveBeenCalled();
  });

  it("certificado vencido não impede cancelar a nota", async () => {
    found(makeInvoice({ status: "AUTHORIZED", externalId: "inv_abc123" }));
    repo.getSettings.mockResolvedValue({ ...notaasSettings, certificateExpiresAt: expiredCert() });
    const out = await uc.cancel("b1", "i1", "motivo com mais de quinze");
    expect(provider.cancel).toHaveBeenCalledTimes(1);
    expect(out.cancelPending).toBe(true);
  });

  it("estágio do cancelamento: em análise grava o aviso e o DTO distingue de pedido registrado", async () => {
    found(
      makeInvoice({ status: "AUTHORIZED", externalId: "inv_abc123", cancelRequestedAt: new Date() })
    );
    provider.getStatus.mockResolvedValue({
      status: "AUTHORIZED",
      cancelPending: true,
      cancelStage: "ANALYSIS",
    });
    const inAnalysis = await uc.get("b1", "i1");
    expect(repo.update.mock.calls.at(-1)![1]).toMatchObject({
      errorMessage: CANCEL_ANALYSIS_NOTICE,
    });
    expect(inAnalysis.cancelStage).toBe("ANALYSIS");

    // Provedor volta a reportar só a fila (pedido registrado): o aviso de análise é removido.
    found(
      makeInvoice({
        status: "AUTHORIZED",
        externalId: "inv_abc123",
        cancelRequestedAt: new Date(),
        errorMessage: CANCEL_ANALYSIS_NOTICE,
      })
    );
    provider.getStatus.mockResolvedValue({
      status: "AUTHORIZED",
      cancelPending: true,
      cancelStage: "REQUESTED",
    });
    const requested = await uc.get("b1", "i1");
    expect(repo.update.mock.calls.at(-1)![1]).toMatchObject({ errorMessage: null });
    expect(requested.cancelStage).toBe("REQUESTED");
  });

  it("aprovação do cancelamento usa a data cancelledAt da Notaas e limpa o aviso de análise", async () => {
    found(
      makeInvoice({
        status: "AUTHORIZED",
        externalId: "inv_abc123",
        cancelRequestedAt: new Date(),
        errorMessage: CANCEL_ANALYSIS_NOTICE,
      })
    );
    provider.getStatus.mockResolvedValue({
      status: "CANCELED",
      canceledAt: new Date("2026-12-10T12:00:00.000Z"),
    });
    const out = await uc.get("b1", "i1");
    expect(repo.update.mock.calls.at(-1)![1]).toMatchObject({
      status: "CANCELED",
      canceledAt: new Date("2026-12-10T12:00:00.000Z"),
      errorMessage: null,
      cancelRequestedAt: null,
    });
    expect(out.canceledAt).toEqual(new Date("2026-12-10T12:00:00.000Z"));
    expect(out.cancelStage).toBeNull();
  });

  it("recusa do provedor no cancelamento vira 422 com o motivo (nada é gravado)", async () => {
    found(makeInvoice({ status: "AUTHORIZED", externalId: "inv_abc123" }));
    provider.cancel.mockResolvedValue({
      canceled: false,
      pending: false,
      errorMessage: "Provedor indisponível.",
    });
    await expect(uc.cancel("b1", "i1", "motivo com mais de quinze")).rejects.toMatchObject({
      statusCode: 422,
      message: "Provedor indisponível.",
    });
    expect(repo.update).not.toHaveBeenCalled();
  });

  it("filtro CANCEL_PENDING da lista busca só notas com pedido pendente", async () => {
    await uc.list("b1", { page: 1, pageSize: 20, status: "CANCEL_PENDING" });
    expect(repo.list.mock.calls[0][1].cancelPending).toBe(true);
    expect(repo.list.mock.calls[0][1].statuses).toBeUndefined();

    await uc.list("b1", { page: 1, pageSize: 20, status: "ISSUED" });
    expect(repo.list.mock.calls[1][1].cancelPending).toBeUndefined();
    expect(repo.list.mock.calls[1][1].statuses).toEqual(["AUTHORIZED"]);
  });

  it("homologationNotice: simulada avisa sempre; real, só enquanto o ambiente atual for homologação", async () => {
    // Ambiente atual = homologação (fixture): nota real emitida avisa "sem valor fiscal".
    found(makeInvoice({ status: "AUTHORIZED", externalId: "inv_abc123" }));
    expect((await uc.get("b1", "i1")).homologationNotice).toBe(true);

    repo.getSettings.mockResolvedValue({ ...notaasSettings, environment: "PRODUCTION" });
    expect((await uc.get("b1", "i1")).homologationNotice).toBe(false);

    // Nota simulada continua marcada como sem valor fiscal mesmo com produção configurada.
    found(makeInvoice({ status: "AUTHORIZED", externalId: "SIM-i1" }));
    expect((await uc.get("b1", "i1")).homologationNotice).toBe(true);

    // Nota ainda na fila (não autorizada) não avisa.
    repo.getSettings.mockResolvedValue({ ...notaasSettings });
    found(queued());
    provider.getStatus.mockResolvedValue({ status: "PROCESSING" });
    expect((await uc.get("b1", "i1")).homologationNotice).toBe(false);
  });

  it("falha de rede é recuperável sem trocar a tentativa", async () => {
    provider.issue.mockRejectedValue(new Error("Não foi possível falar com a Notaas"));
    const out = await uc.issue("b1", issueInput);
    expect(out.status).toBe("PROCESSING");
    found(makeInvoice(repo.create.mock.calls[0][0]));
    await expect(uc.processIssue("b1", "i1", 1)).rejects.toThrow(/Notaas/);
    expect(repo.update).not.toHaveBeenCalled();
  });

  it("get sincroniza: nota processando vira emitida com número, chave e XML", async () => {
    found(queued());
    provider.getStatus.mockResolvedValue({
      status: "AUTHORIZED",
      number: "123",
      protocol: "CHAVE50",
      issuedAt: new Date("2026-12-15T12:00:00Z"),
    });
    const out = await uc.get("b1", "i1");
    expect(provider.getStatus.mock.calls[0][1]).toEqual({ externalId: "inv_abc123" });
    expect(repo.update.mock.calls[0][1]).toMatchObject({
      status: "AUTHORIZED",
      number: "123",
      protocol: "CHAVE50",
      xmlContent: "<xml/>",
    });
    expect(out.status).toBe("ISSUED");
    expect(out.number).toBe("123");
  });

  it("nota emitida sem número fica pendente com aviso visível (pendingNotice) até o número chegar", async () => {
    found(queued());
    provider.getStatus.mockResolvedValue({
      status: "PROCESSING",
      errorMessage:
        "A Notaas ainda não informou o número da nota (chave de acesso). A emissão segue pendente até o número estar disponível.",
    });
    const out = await uc.get("b1", "i1");
    expect(repo.update.mock.calls[0][1]).toMatchObject({
      errorMessage: expect.stringMatching(/segue pendente/),
    });
    expect(out.status).toBe("PROCESSING");
    expect(out.pendingNotice).toMatch(/segue pendente/);
  });

  it("get sincroniza: rejeição do município vira REJECTED com a mensagem", async () => {
    found(queued());
    provider.getStatus.mockResolvedValue({
      status: "REJECTED",
      errorMessage: "E0312 - CNPJ inválido",
    });
    const out = await uc.get("b1", "i1");
    expect(out.status).toBe("REJECTED");
    expect(out.rejectionReason).toBe("E0312 - CNPJ inválido");
  });

  it("falha transitória ao consultar o provedor mantém a nota processando", async () => {
    found(queued());
    provider.getStatus.mockRejectedValue(new Error("timeout"));
    const out = await uc.get("b1", "i1");
    expect(out.status).toBe("PROCESSING");
    expect(repo.update).not.toHaveBeenCalled();
  });

  it("não consulta o provedor para nota do provedor simulado nem para nota já emitida", async () => {
    found(queued({ externalId: "SIM-i1" }));
    await uc.get("b1", "i1");
    found(makeInvoice({ status: "AUTHORIZED", externalId: "inv_abc123" }));
    await uc.get("b1", "i1");
    expect(provider.getStatus).not.toHaveBeenCalled();
  });

  it("listagem sincroniza as notas processando antes de calcular o resumo", async () => {
    repo.list.mockResolvedValue({
      records: [queued(), makeInvoice({ id: "i2", status: "AUTHORIZED" })],
      total: 2,
    });
    provider.getStatus.mockResolvedValue({ status: "AUTHORIZED", number: "9", protocol: "C" });
    const out = await uc.list("b1", { page: 1, pageSize: 20 });
    expect(repo.getSettings).toHaveBeenCalledTimes(1);
    expect(provider.getStatus).toHaveBeenCalledTimes(1);
    expect(out.items.map((i) => i.status)).toEqual(["ISSUED", "ISSUED"]);
  });

  it("cancelamento é assíncrono: a nota segue emitida, marcada como pendente", async () => {
    found(makeInvoice({ status: "AUTHORIZED", externalId: "inv_abc123", number: "123" }));
    const out = await uc.cancel("b1", "i1", "motivo com mais de quinze");
    expect(provider.cancel.mock.calls[0][1]).toMatchObject({ externalId: "inv_abc123" });
    expect(repo.update.mock.calls[0][1]).toMatchObject({
      cancelReason: "motivo com mais de quinze",
    });
    expect(repo.update.mock.calls[0][1].cancelRequestedAt).toBeInstanceOf(Date);
    expect(out.status).toBe("ISSUED");
    expect(out.cancelPending).toBe(true);
  });

  it("recusa novo pedido de cancelamento enquanto há um pendente", async () => {
    found(
      makeInvoice({ status: "AUTHORIZED", externalId: "inv_abc123", cancelRequestedAt: new Date() })
    );
    await expect(uc.cancel("b1", "i1", "motivo com mais de quinze")).rejects.toMatchObject({
      statusCode: 400,
    });
  });

  it("cancelamento pendente: aprovado vira CANCELED; indeferido volta ao normal com aviso", async () => {
    const pending = makeInvoice({
      status: "AUTHORIZED",
      externalId: "inv_abc123",
      cancelRequestedAt: new Date(),
    });
    found(pending);
    provider.getStatus.mockResolvedValue({ status: "CANCELED" });
    expect((await uc.get("b1", "i1")).status).toBe("CANCELED");

    provider.getStatus.mockResolvedValue({ status: "AUTHORIZED", cancelRejected: true });
    const out = await uc.get("b1", "i1");
    expect(repo.update.mock.calls.at(-1)![1]).toMatchObject({
      cancelRequestedAt: null,
      cancelReason: null,
    });
    expect(out.status).toBe("ISSUED");
    expect(out.cancelPending).toBe(false);
  });

  it("nota autorizada nunca regride por resposta de erro do provedor", async () => {
    found(
      makeInvoice({ status: "AUTHORIZED", externalId: "inv_abc123", cancelRequestedAt: new Date() })
    );
    provider.getStatus.mockResolvedValue({ status: "ERROR", errorMessage: "x" });
    expect((await uc.get("b1", "i1")).status).toBe("ISSUED");
  });

  it("reemitir nota que o provedor reprovou usa NOVA tentativa (nova chave de idempotência)", async () => {
    found(makeInvoice({ status: "REJECTED", externalId: "inv_abc123", providerAttempt: 1 }));
    await uc.reissue("b1", "i1");
    expect(repo.update.mock.calls[0][1]).toMatchObject({
      externalId: null,
      providerAttempt: { increment: 1 },
    });
  });

  it("reemitir após falha de rede (sem id do provedor) repete a MESMA tentativa", async () => {
    found(makeInvoice({ status: "ERROR", externalId: null, providerAttempt: 2 }));
    await uc.reissue("b1", "i1");
    expect(repo.update.mock.calls[0][1]).not.toHaveProperty("providerAttempt");
    found(makeInvoice({ ...repo.update.mock.calls[0][1], providerAttempt: 2 }));
    await uc.processIssue("b1", "i1", 2);
    expect(provider.issue.mock.calls[0][1].attempt).toBe(2);
  });

  it("reemitir nota ainda na fila do provedor só consulta o andamento (não duplica)", async () => {
    found(queued());
    provider.getStatus.mockResolvedValue({ status: "PROCESSING" });
    const out = await uc.reissue("b1", "i1");
    expect(provider.issue).not.toHaveBeenCalled();
    expect(out.status).toBe("PROCESSING");
  });

  it("PDF e XML de nota real vêm da Notaas (e o XML ausente é buscado sob demanda e guardado)", async () => {
    found(
      makeInvoice({
        status: "AUTHORIZED",
        externalId: "inv_abc123",
        protocol: "CHAVE50",
        xmlContent: null,
      })
    );
    expect((await uc.getPdf("b1", "i1")).buffer?.toString()).toBe("%PDF-real");
    expect(await uc.getXml("b1", "i1")).toBe("<xml/>");
    expect(repo.update).toHaveBeenCalledWith("i1", { xmlContent: "<xml/>" });
  });

  it("getPdf de nota real sem protocolo nunca cai no PDF genérico: 409 com aviso claro", async () => {
    found(
      makeInvoice({ status: "AUTHORIZED", externalId: "inv_abc123", protocol: null, pdfUrl: null })
    );
    await expect(uc.getPdf("b1", "i1")).rejects.toMatchObject({
      statusCode: 409,
      message: expect.stringMatching(/PDF oficial desta nota ainda não está disponível/),
    });
    expect(provider.fetchPdf).not.toHaveBeenCalled();
  });

  it("getPdf de nota simulada continua usando o auxiliar gerado pelo sistema", async () => {
    found(makeInvoice({ status: "AUTHORIZED", externalId: "SIM-i1", number: "000001" }));
    const out = await uc.getPdf("b1", "i1");
    expect(out.buffer?.toString("latin1").startsWith("%PDF")).toBe(true);
    expect(provider.fetchPdf).not.toHaveBeenCalled();
  });

  it("reenvio de nota real sem PDF oficial é recusado (422) e nunca usa o auxiliar genérico", async () => {
    found(
      makeInvoice({
        status: "AUTHORIZED",
        externalId: "inv_abc123",
        protocol: null,
        pdfUrl: null,
        recipientEmail: "a@b.com",
      })
    );

    await expect(uc.resend("b1", "i1", "EMAIL")).rejects.toMatchObject({
      statusCode: 422,
      message: expect.stringMatching(/PDF oficial/),
    });
    expect(channels.sendEmail).not.toHaveBeenCalled();
  });

  it("reenvio de nota real anexa o PDF oficial (DANFSe) da Notaas, sem marca de simulado", async () => {
    found(
      makeInvoice({
        status: "AUTHORIZED",
        externalId: "inv_abc123",
        protocol: "CHAVE50",
        recipientEmail: "a@b.com",
      })
    );

    const out = await uc.resend("b1", "i1", "EMAIL");

    expect(out.channel).toBe("EMAIL");
    expect(provider.fetchPdf).toHaveBeenCalledWith(expect.anything(), { externalId: "inv_abc123" });
    const input = channels.sendEmail.mock.calls[0][0];
    expect(Buffer.from(input.attachments[0].contentBase64, "base64").toString()).toBe("%PDF-real");
    expect(input.subject).not.toMatch(/SIMULADA/);
    expect(input.html).not.toMatch(/Documento simulado/);
  });

  it("reenvio baixa o PDF hospedado (pdfUrl) e recusa com 422 se o download falhar", async () => {
    found(
      makeInvoice({
        status: "AUTHORIZED",
        externalId: "inv_abc123",
        pdfUrl: "https://storage.local/nfse.pdf",
        protocol: null,
        recipientEmail: "a@b.com",
      })
    );
    channels.fetchPdf.mockResolvedValue(Buffer.from("%PDF-url"));

    await uc.resend("b1", "i1", "EMAIL");
    expect(channels.fetchPdf).toHaveBeenCalledWith("https://storage.local/nfse.pdf");
    expect(
      Buffer.from(
        channels.sendEmail.mock.calls[0][0].attachments[0].contentBase64,
        "base64"
      ).toString()
    ).toBe("%PDF-url");

    channels.sendEmail.mockClear();
    channels.fetchPdf.mockRejectedValue(new Error("timeout"));
    await expect(uc.resend("b1", "i1", "EMAIL")).rejects.toMatchObject({ statusCode: 422 });
    expect(channels.sendEmail).not.toHaveBeenCalled();
  });

  it("nota antiga do provedor simulado continua sendo atendida pelo simulado após trocar para Notaas", async () => {
    const kinds: string[] = [];
    uc = new InvoiceUseCases(repo as unknown as InvoiceRepository, (k) => {
      kinds.push(k);
      return { cancel: vi.fn().mockResolvedValue({ canceled: true }) } as never;
    });
    found(makeInvoice({ status: "AUTHORIZED", externalId: "SIM-i1", number: "000001" }));
    const out = await uc.cancel("b1", "i1", "motivo com mais de quinze");
    expect(kinds).toEqual(["SIMULATED"]);
    expect(out.status).toBe("CANCELED");
  });

  it("testa a conexão só no provedor real e com chave salva", async () => {
    provider.testConnection = vi.fn().mockResolvedValue({ ok: true, message: "ok" });
    expect(await uc.testConnection("b1")).toEqual({ ok: true, message: "ok" });
    repo.getSettings.mockResolvedValue({ ...notaasSettings, notaasApiKeyEnc: null });
    await expect(uc.testConnection("b1")).rejects.toMatchObject({ statusCode: 400 });
    repo.getSettings.mockResolvedValue(settings);
    expect((await uc.testConnection("b1")).ok).toBe(true);
    expect(provider.testConnection).toHaveBeenCalledTimes(1);
  });

  it("guarda a chave da Notaas cifrada e só troca quando uma nova é enviada", async () => {
    repo.getSettings.mockResolvedValue({ ...notaasSettings, projectId: null });
    repo.upsertSettings = vi
      .fn()
      .mockImplementation(async (_b, d) => ({ ...notaasSettings, ...d }));
    const base = {
      legalName: "Barbearia X",
      cnpj: "12.345.678/0001-95",
      municipalRegistration: "1",
      taxRegime: "MEI",
      serviceCode: "06.01",
      issRate: 2,
      city: "Diadema",
      state: "SP",
    };
    await uc.updateSettings(
      "b1",
      fiscalSettingsSchema.parse({
        ...base,
        provider: "NOTAAS",
        notaasApiKey: " ntaas_nova_chave_123 ",
      })
    );
    const saved = repo.upsertSettings.mock.calls[0][1];
    expect(saved.notaasApiKeyEnc).toBeTruthy();
    expect(saved.notaasApiKeyEnc).not.toContain("ntaas_nova");
    expect(saved.provider).toBe("NOTAAS");

    await uc.updateSettings("b1", fiscalSettingsSchema.parse(base));
    expect(repo.upsertSettings.mock.calls[1][1]).not.toHaveProperty("notaasApiKeyEnc");

    repo.getSettings.mockResolvedValue({
      ...notaasSettings,
      projectId: null,
      provider: "FOCUS_NFE",
      environment: "HOMOLOGATION",
      focusNfeApiTokenEnc: "encrypted",
    });
    await expect(
      uc.updateSettings(
        "b1",
        fiscalSettingsSchema.parse({
          ...base,
          provider: "FOCUS_NFE",
          environment: "PRODUCTION",
        })
      )
    ).rejects.toThrow("token Focus");
    await uc.updateSettings(
      "b1",
      fiscalSettingsSchema.parse({
        ...base,
        provider: "FOCUS_NFE",
        cnpj: "11222333000181",
        focusNfePrestadorDeclared: true,
        focusNfeCncDeclared: true,
      })
    );
    expect(repo.upsertSettings.mock.calls[2][1]).toMatchObject({
      focusNfeApiTokenEnc: null,
      focusNfePrestadorDeclared: false,
      focusNfeCncDeclared: false,
    });
  });

  it("rejeita token de organização e chaves fora do padrão", () => {
    const base = {
      legalName: "X",
      cnpj: "12345678000195",
      taxRegime: "MEI",
      state: "SP",
    };
    expect(() =>
      fiscalSettingsSchema.parse({ ...base, notaasApiKey: "ntaas_org_abcdefgh" })
    ).toThrow();
    expect(() => fiscalSettingsSchema.parse({ ...base, notaasApiKey: "abc" })).toThrow();
    expect(fiscalSettingsSchema.parse({ ...base, notaasApiKey: "" }).notaasApiKey).toBeUndefined();
  });

  it("Focus: processa a emissão com CPF reservando a DPS por tentativa", async () => {
    const focusSettings = {
      ...settings,
      provider: "FOCUS_NFE",
      cnpj: "52998224725",
      municipalRegistration: "123",
      focusNfeApiTokenEnc: encryptForTest("token-de-teste"),
      municipalityCode: "4106902",
      focusNfeSerie: 1,
      focusNfeSimplesNacionalOption: 1,
      focusNfeRegimeEspecialTributacao: 0,
      focusNfeTributacaoIss: 1,
      focusNfePrestadorDeclared: true,
      focusNfeCncDeclared: true,
    };
    repo.getSettings.mockResolvedValue(focusSettings);
    repo.reserveNumber.mockResolvedValue(1);
    repo.findById.mockResolvedValue(
      makeInvoice({
        fiscalSnapshot: {
          provider: "FOCUS_NFE",
          cnpj: "52998224725",
          environment: "HOMOLOGATION",
          serviceCode: "060101",
          issRate: 5,
        },
        recipientDoc: "52998224725",
        providerAttempt: 1,
        competence: "2026-12-19",
      })
    );
    const issue = vi.fn().mockResolvedValue({
      status: "PROCESSING",
      externalId: "ref-1",
      protocol: "p1",
    });
    const local = new InvoiceUseCases(
      repo as unknown as InvoiceRepository,
      (() => ({ kind: "FOCUS_NFE", issue, cancel: vi.fn() })) as never,
      channels as unknown as ResendChannels
    );

    await local.processIssue("b1", "i1", 1);

    expect(repo.reserveNumber).toHaveBeenCalledTimes(1);
    const [cfg, input] = issue.mock.calls[0]!;
    expect(cfg.cnpj).toBe("52998224725");
    expect(input.dps).toEqual(
      expect.objectContaining({ serie: 1, numero: 1, dataCompetencia: "2026-12-19" })
    );
  });

  it("Focus: repetir a MESMA tentativa reutiliza a DPS persistida (idempotência)", async () => {
    const focusSettings = {
      ...settings,
      provider: "FOCUS_NFE",
      cnpj: "12345678000195",
      focusNfeApiTokenEnc: encryptForTest("token-de-teste"),
      municipalityCode: "4106902",
      focusNfeSimplesNacionalOption: 1,
      focusNfeRegimeEspecialTributacao: 0,
      focusNfeTributacaoIss: 1,
      focusNfePrestadorDeclared: true,
    };
    repo.getSettings.mockResolvedValue(focusSettings);
    repo.findById.mockResolvedValue(
      makeInvoice({
        fiscalSnapshot: {
          provider: "FOCUS_NFE",
          cnpj: "12345678000195",
          environment: "HOMOLOGATION",
          serviceCode: "060101",
          issRate: 5,
          focusDps: {
            attempt: 1,
            serie: 1,
            numero: 99,
            dataEmissao: "2026-12-19T12:00:00.000Z",
            dataCompetencia: "2026-12-19",
          },
        },
        recipientDoc: "52998224725",
        providerAttempt: 1,
      })
    );
    const issue = vi.fn().mockResolvedValue({ status: "PROCESSING", externalId: "ref-1" });
    const local = new InvoiceUseCases(
      repo as unknown as InvoiceRepository,
      (() => ({ kind: "FOCUS_NFE", issue, cancel: vi.fn() })) as never,
      channels as unknown as ResendChannels
    );

    await local.processIssue("b1", "i1", 1);

    expect(repo.reserveNumber).not.toHaveBeenCalled();
    expect(issue.mock.calls[0]![1].dps).toEqual(
      expect.objectContaining({ numero: 99, dataEmissao: "2026-12-19T12:00:00.000Z" })
    );
  });

  it("Focus: erro 4xx do provedor vira ERROR visível, não retry infinito", async () => {
    repo.getSettings.mockResolvedValue({
      ...settings,
      provider: "FOCUS_NFE",
      cnpj: "52998224725",
      focusNfeApiTokenEnc: encryptForTest("token-de-teste"),
      municipalityCode: "4106902",
      focusNfeSimplesNacionalOption: 1,
      focusNfeRegimeEspecialTributacao: 0,
      focusNfeTributacaoIss: 1,
      focusNfePrestadorDeclared: true,
      focusNfeCncDeclared: true,
    });
    repo.findById.mockResolvedValue(
      makeInvoice({
        fiscalSnapshot: {
          provider: "FOCUS_NFE",
          cnpj: "52998224725",
          environment: "HOMOLOGATION",
          serviceCode: "060101",
          issRate: 5,
        },
        recipientDoc: "52998224725",
        providerAttempt: 1,
        competence: "2026-12-19",
      })
    );
    const local = new InvoiceUseCases(
      repo as unknown as InvoiceRepository,
      (() => ({
        kind: "FOCUS_NFE",
        issue: vi.fn().mockRejectedValue(new AppError("Token da Focus NFe inválido.", 400)),
        cancel: vi.fn(),
      })) as never,
      channels as unknown as ResendChannels
    );

    await local.processIssue("b1", "i1", 1);

    expect(repo.update).toHaveBeenLastCalledWith(
      "i1",
      expect.objectContaining({ status: "ERROR", errorMessage: expect.stringMatching(/Token/) })
    );
  });

  it("Focus: pendências bloqueiam a emissão e vão no payload do erro", async () => {
    repo.getSettings.mockResolvedValue({
      ...settings,
      provider: "FOCUS_NFE",
      cnpj: "52998224725",
      focusNfeApiTokenEnc: encryptForTest("token-de-teste"),
      municipalityCode: "4106902",
      focusNfeSimplesNacionalOption: 1,
      focusNfeRegimeEspecialTributacao: 0,
      focusNfeTributacaoIss: 1,
      focusNfePrestadorDeclared: false,
      focusNfeCncDeclared: false,
      municipalRegistration: null,
    });

    await expect(uc.issue("b1", issueInput)).rejects.toMatchObject({
      statusCode: 400,
      errors: {
        pendingRequirements: expect.arrayContaining([
          expect.objectContaining({ key: "prestador_registration", status: "PENDING" }),
          expect.objectContaining({ key: "cnc_registration", status: "PENDING" }),
        ]),
      },
    });
    expect(repo.create).not.toHaveBeenCalled();
  });
});

describe("contrato com o front", () => {
  it("sem configuração devolve defaults e NOT_CONFIGURED", () => {
    const dto = toSettingsDto(null);
    expect(dto).toMatchObject({
      legalName: "",
      cnpj: "",
      integrationStatus: "NOT_CONFIGURED",
      certificateUploaded: false,
      certificateExpiresAt: null,
    });
  });

  it("provedor real sem a chave da Notaas fica IN_REVIEW; com a chave fica ACTIVE", () => {
    const dto = toSettingsDto({ ...settings, provider: "NOTAAS" } as never);
    expect(dto.integrationStatus).toBe("IN_REVIEW");
    expect(dto.notaasKeyConfigured).toBe(false);
    const ready = toSettingsDto({
      ...settings,
      provider: "NOTAAS",
      projectId: "project",
      notaasApiKeyEnc: "x",
    } as never);
    expect(ready.integrationStatus).toBe("ACTIVE");
    expect(ready).not.toHaveProperty("notaasApiKeyEnc");
  });

  it("nota antiga sem itens vira um item único", () => {
    const dto = toInvoiceDto(makeInvoice({ status: "AUTHORIZED" }) as never);
    expect(dto.items).toEqual([{ description: "Corte", quantity: 1, unitAmountCents: 10000 }]);
    expect(dto.pdfUrl).toBe("/api/invoices/i1/pdf");
  });

  it("DTO expõe o estado do envio automático por canal para o detalhe da nota", () => {
    const dto = toInvoiceDto(
      makeInvoice({
        status: "AUTHORIZED",
        autoDelivery: { EMAIL: { status: "FAILED" }, WHATSAPP: { status: "SENT" } },
      }) as never
    );
    expect(dto.autoEmailStatus).toBe("FAILED");
    expect(dto.autoWhatsappStatus).toBe("SENT");

    const empty = toInvoiceDto(makeInvoice({ status: "AUTHORIZED" }) as never);
    expect(empty.autoEmailStatus).toBeNull();
    expect(empty.autoWhatsappStatus).toBeNull();
  });

  it("valida o payload de emissão (documento opcional, itens em centavos)", () => {
    const ok = issueInvoiceSchema.parse({
      customerName: "Ana",
      customerDocument: null,
      customerEmail: null,
      items: [{ description: "Corte", quantity: 1, unitAmountCents: 5000 }],
    });
    expect(ok.customerDocument).toBeNull();
    expect(() =>
      issueInvoiceSchema.parse({ ...ok, customerDocument: "123", items: ok.items })
    ).toThrow();
    expect(() => issueInvoiceSchema.parse({ ...ok, items: [] })).toThrow();
  });

  it("início do mês é calculado no fuso de Brasília", () => {
    expect(startOfMonthBrt(new Date("2026-12-01T01:00:00Z")).toISOString()).toBe(
      "2026-11-01T03:00:00.000Z"
    );
    expect(startOfMonthBrt(new Date("2026-12-15T12:00:00Z")).toISOString()).toBe(
      "2026-12-01T03:00:00.000Z"
    );
  });

  it("gera PDF válido", () => {
    const pdf = buildSimplePdf(["Olá (teste)"]).toString("latin1");
    expect(pdf.startsWith("%PDF-1.4")).toBe(true);
    expect(pdf.trimEnd().endsWith("%%EOF")).toBe(true);
  });

  it("corpo do reenvio: e-mail opcional normalizado e telefone validado", () => {
    expect(resendEmailSchema.parse({})).toEqual({ to: undefined });
    expect(resendEmailSchema.parse({ to: "  Ana@Exemplo.com " })).toEqual({
      to: "ana@exemplo.com",
    });
    expect(() => resendEmailSchema.parse({ to: "invalido" })).toThrow();
    expect(resendWhatsAppSchema.parse({})).toEqual({ to: undefined });
    expect(resendWhatsAppSchema.parse({ to: "(11) 99999-8888" }).to).toBe("(11) 99999-8888");
    expect(() => resendWhatsAppSchema.parse({ to: "123" })).toThrow();
  });

  it("normaliza telefone BR com ou sem DDI 55 e com máscara", () => {
    expect(normalizeBrazilPhone("(11) 99999-8888")).toBe("5511999998888");
    expect(normalizeBrazilPhone("11 99999-8888")).toBe("5511999998888");
    expect(normalizeBrazilPhone("+55 11 99999-8888")).toBe("5511999998888");
    expect(normalizeBrazilPhone("5511999998888")).toBe("5511999998888");
    expect(normalizeBrazilPhone("99999-8888")).toBeNull(); // sem DDD
    expect(normalizeBrazilPhone("123")).toBeNull();
    expect(normalizeBrazilPhone("01 99999-8888")).toBeNull(); // DDD inválido
  });

  it("Focus: pendências somem do DTO quando atendidas e voltam quando reaparecem", () => {
    const focus = {
      ...settings,
      provider: "FOCUS_NFE",
      cnpj: "52998224725",
      focusNfeApiTokenEnc: "x",
      municipalityCode: "4106902",
      focusNfeSimplesNacionalOption: 1,
      focusNfeRegimeEspecialTributacao: 0,
      focusNfeTributacaoIss: 1,
      focusNfePrestadorDeclared: true,
      focusNfeCncDeclared: true,
      municipalRegistration: "123",
    };
    const ready = toSettingsDto(focus as never);
    expect(ready.documentType).toBe("CPF");
    expect(ready.focusNfeKeyConfigured).toBe(true);
    expect(ready).not.toHaveProperty("pendingRequirements");
    expect(ready.focusVerification).toMatchObject({ eligibility: "DECLARED" });
    expect(toSettingsDto({ ...focus, cnpj: "12345678000195" } as never).documentType).toBe("CNPJ");

    const missing = toSettingsDto({ ...focus, focusNfeTributacaoIss: null } as never);
    expect(missing.pendingRequirements).toEqual([
      expect.objectContaining({ key: "tributacao_iss", status: "PENDING" }),
    ]);
  });
});

describe("buildSimplePdf", () => {
  it("mantém os acentos", () => {
    expect(buildSimplePdf(["João — Serviço"]).toString("latin1")).toContain("João - Serviço");
  });
});

describe("cópia da nota para o dono", () => {
  const nota = {
    id: "i1",
    barbershopId: "b1",
    appointmentId: null,
    status: "AUTHORIZED",
    number: "42",
    externalId: "SIM-1",
    recipientName: "João",
    recipientDoc: "12345678901",
    description: "Corte",
    items: [{ description: "Corte", quantity: 2, unitAmountCents: 2000 }],
    serviceValue: 40,
    issValue: 2,
    competence: "2026-12-17",
    fiscalSnapshot: { cnpj: "11222333000181", issRate: 5 },
    autoDelivery: null,
  };

  function montar(autoDelivery: unknown = null) {
    const repo = {
      findById: vi.fn().mockResolvedValue({ ...nota, autoDelivery }),
      findOwnerPhone: vi.fn().mockResolvedValue("11999998888"),
      findAppointmentPhones: vi.fn().mockResolvedValue(new Map()),
      getShopName: vi.fn().mockResolvedValue("Salão"),
      update: vi.fn(),
    };
    const channels = {
      requireWhatsAppInstance: vi.fn().mockResolvedValue("inst"),
      sendWhatsApp: vi.fn().mockResolvedValue({ ok: true }),
    };
    const uc = new InvoiceUseCases(repo as never, undefined as never, channels as never);
    return { uc, repo, channels };
  }

  it("envia os dados completos ao dono e marca como enviado", async () => {
    const { uc, repo, channels } = montar();
    await uc.sendOwnerCopy("b1", "i1");
    const [{ phone, caption }] = channels.sendWhatsApp.mock.calls[0]!;
    expect(phone).toBe("5511999998888");
    for (const dado of ["12345678901", "11222333000181", "17/12/2026", "2x Corte", "ISS"])
      expect(caption).toContain(dado);
    expect(repo.update).toHaveBeenCalledWith("i1", {
      autoDelivery: { OWNER_WHATSAPP: expect.objectContaining({ status: "SENT" }) },
    });
  });

  it("não repete o que já foi enviado", async () => {
    const { uc, channels } = montar({ OWNER_WHATSAPP: { status: "SENT" } });
    await uc.sendOwnerCopy("b1", "i1");
    expect(channels.sendWhatsApp).not.toHaveBeenCalled();
  });
});
