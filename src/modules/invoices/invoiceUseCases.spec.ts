import { describe, it, expect, vi, beforeEach } from "vitest";
import { InvoiceUseCases, startOfMonthBrt, toInvoiceDto, toSettingsDto } from "./invoiceUseCases";
import type { InvoiceRepository } from "./invoiceRepository";
import { buildSimplePdf } from "./minimalPdf";
import { issueInvoiceSchema, fiscalSettingsSchema } from "./invoiceSchema";

vi.mock("@/libs/prismaClient", () => ({ prisma: {} }));

process.env.INTEGRATION_ENCRYPTION_KEY = "a".repeat(64);

const settings = {
  id: "s1", barbershopId: "b1", enabled: true, provider: "SIMULATED", environment: "HOMOLOGATION",
  cnpj: "12345678000190", legalName: "Loja", municipalRegistration: null, serviceCode: "1.01",
  taxRegime: "MEI", city: "São Paulo", state: "SP",
  issRate: 5, nextNumber: 2, certificateEnc: null, certificatePasswordEnc: null,
  certificateFileName: null, certificateUploadedAt: null, createdAt: new Date(), updatedAt: new Date(),
};

function makeInvoice(over: Record<string, unknown> = {}) {
  return {
    id: "i1", barbershopId: "b1", appointmentId: null, number: null, externalId: null, protocol: null,
    status: "PROCESSING", recipientName: "Ana", recipientDoc: "12345678901", recipientEmail: null,
    description: "Corte", items: null, serviceValue: 100, issValue: 5, xmlContent: null, pdfUrl: null,
    idempotencyKey: null, errorMessage: null, issuedAt: null, canceledAt: null, cancelReason: null,
    createdAt: new Date(), updatedAt: new Date(), ...over,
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
      saveCertificate: vi.fn().mockResolvedValue(settings),
      list: vi.fn().mockResolvedValue({ records: [], total: 0 }),
      summary: vi.fn().mockResolvedValue({
        issuedMonthValue: 250.5, issuedMonthCount: 3, pendingCount: 1, rejectedCount: 2,
      }),
    };
    uc = new InvoiceUseCases(repo as unknown as InvoiceRepository);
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

  it("provedor real não implementado vira REJECTED com o motivo", async () => {
    repo.getSettings.mockResolvedValue({ ...settings, provider: "NOTAAS" });
    repo.update.mockImplementation(async (_id, d) => makeInvoice(d));
    const out = await uc.issue("b1", issueInput);
    expect(out.status).toBe("REJECTED");
    expect(out.rejectionReason).toMatch(/Notaas/);
  });

  it("só cancela notas emitidas", async () => {
    repo.findById.mockResolvedValue(makeInvoice({ status: "ERROR" }));
    await expect(uc.cancel("b1", "i1", "motivo com mais de quinze")).rejects.toMatchObject({ statusCode: 400 });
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

  it("reenvio valida status e e-mail antes de informar que o canal não está ligado", async () => {
    repo.findById.mockResolvedValue(makeInvoice({ status: "PROCESSING" }));
    await expect(uc.resend("b1", "i1", "EMAIL")).rejects.toMatchObject({ statusCode: 400 });
    repo.findById.mockResolvedValue(makeInvoice({ status: "AUTHORIZED", recipientEmail: null }));
    await expect(uc.resend("b1", "i1", "EMAIL")).rejects.toMatchObject({ statusCode: 400 });
    repo.findById.mockResolvedValue(makeInvoice({ status: "AUTHORIZED", recipientEmail: "a@b.com" }));
    await expect(uc.resend("b1", "i1", "EMAIL")).rejects.toMatchObject({ statusCode: 501 });
  });

  it("listagem devolve items/total/pageSize/summary em centavos e traduz status e datas", async () => {
    repo.list.mockResolvedValue({ records: [makeInvoice({ status: "AUTHORIZED" })], total: 41 });
    const out = await uc.list("b1", { page: 2, pageSize: 20, status: "REJECTED", from: "2026-12-01", to: "2026-12-15" });
    const filters = repo.list.mock.calls[0][1];
    expect(filters.statuses).toEqual(["REJECTED", "ERROR"]);
    expect(filters.skip).toBe(20);
    expect(filters.createdFrom.toISOString()).toBe("2026-12-01T03:00:00.000Z");
    expect(filters.createdTo.toISOString()).toBe("2026-12-16T02:59:59.999Z");
    expect(out.items[0].status).toBe("ISSUED");
    expect(out).toMatchObject({ total: 41, page: 2, pageSize: 20 });
    expect(out.summary).toEqual({
      issuedMonthCents: 25050, issuedMonthCount: 3, pendingCount: 1, rejectedCount: 2,
    });
  });

  it("404 para nota de outro salão/inexistente", async () => {
    repo.findById.mockResolvedValue(null);
    await expect(uc.get("b1", "x")).rejects.toMatchObject({ statusCode: 404 });
  });

  it("valida o certificado e nunca devolve o conteúdo", async () => {
    await expect(uc.uploadCertificate("b1", { filename: "a.txt", buffer: Buffer.from("x") }, "s"))
      .rejects.toMatchObject({ statusCode: 400 });
    const out = await uc.uploadCertificate("b1", { filename: "a.pfx", buffer: Buffer.from("x") }, "senha");
    expect(out).not.toHaveProperty("certificateEnc");
    expect(out.certificateUploaded).toBeDefined();
    const saved = repo.saveCertificate.mock.calls[0][1];
    expect(saved.certificateEnc).not.toContain("eA=="); // não é base64 puro
  });

  it("salva configuração fiscal nova com emissão ativa e provedor simulado", async () => {
    repo.getSettings.mockResolvedValue(null);
    const out = await uc.updateSettings("b1", fiscalSettingsSchema.parse({
      legalName: "Barbearia X", cnpj: "12.345.678/0001-90", municipalRegistration: "123",
      taxRegime: "MEI", serviceCode: "06.01", issRate: 2.5, city: "Diadema", state: "sp",
    }));
    const saved = repo.upsertSettings.mock.calls[0][1];
    expect(saved).toMatchObject({ enabled: true, provider: "SIMULATED", cnpj: "12345678000190", state: "SP" });
    expect(out.integrationStatus).toBe("ACTIVE");
  });
});

describe("contrato com o front", () => {
  it("sem configuração devolve defaults e NOT_CONFIGURED", () => {
    const dto = toSettingsDto(null);
    expect(dto).toMatchObject({
      legalName: "", cnpj: "", integrationStatus: "NOT_CONFIGURED", certificateUploaded: false, certificateExpiresAt: null,
    });
  });

  it("provedor real sem certificado fica IN_REVIEW", () => {
    expect(toSettingsDto({ ...settings, provider: "NOTAAS" } as never).integrationStatus).toBe("IN_REVIEW");
  });

  it("nota antiga sem itens vira um item único", () => {
    const dto = toInvoiceDto(makeInvoice({ status: "AUTHORIZED" }) as never);
    expect(dto.items).toEqual([{ description: "Corte", quantity: 1, unitAmountCents: 10000 }]);
    expect(dto.pdfUrl).toBe("/api/invoices/i1/pdf");
  });

  it("valida o payload de emissão (documento opcional, itens em centavos)", () => {
    const ok = issueInvoiceSchema.parse({
      customerName: "Ana", customerDocument: null, customerEmail: null,
      items: [{ description: "Corte", quantity: 1, unitAmountCents: 5000 }],
    });
    expect(ok.customerDocument).toBeNull();
    expect(() => issueInvoiceSchema.parse({ ...ok, customerDocument: "123", items: ok.items })).toThrow();
    expect(() => issueInvoiceSchema.parse({ ...ok, items: [] })).toThrow();
  });

  it("início do mês é calculado no fuso de Brasília", () => {
    expect(startOfMonthBrt(new Date("2026-12-01T01:00:00Z")).toISOString()).toBe("2026-11-01T03:00:00.000Z");
    expect(startOfMonthBrt(new Date("2026-12-15T12:00:00Z")).toISOString()).toBe("2026-12-01T03:00:00.000Z");
  });

  it("gera PDF válido", () => {
    const pdf = buildSimplePdf(["Olá (teste)"]).toString("latin1");
    expect(pdf.startsWith("%PDF-1.4")).toBe(true);
    expect(pdf.trimEnd().endsWith("%%EOF")).toBe(true);
  });
});
