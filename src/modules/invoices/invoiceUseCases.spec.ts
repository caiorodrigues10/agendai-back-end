import { describe, it, expect, vi, beforeEach } from "vitest";
import { InvoiceUseCases } from "./invoiceUseCases";
import type { InvoiceRepository } from "./invoiceRepository";
import { buildSimplePdf } from "./minimalPdf";

vi.mock("@/libs/prismaClient", () => ({ prisma: {} }));

process.env.INTEGRATION_ENCRYPTION_KEY = "a".repeat(64);

const settings = {
  id: "s1", barbershopId: "b1", enabled: true, provider: "SIMULATED", environment: "HOMOLOGATION",
  cnpj: "12345678000190", legalName: "Loja", municipalRegistration: null, serviceCode: "1.01",
  issRate: 5, nextNumber: 2, certificateEnc: null, certificatePasswordEnc: null,
  certificateFileName: null, certificateUploadedAt: null, createdAt: new Date(), updatedAt: new Date(),
};

function makeInvoice(over: Record<string, unknown> = {}) {
  return {
    id: "i1", barbershopId: "b1", appointmentId: null, number: null, externalId: null, protocol: null,
    status: "PROCESSING", recipientName: "Ana", recipientDoc: "12345678901", recipientEmail: null,
    description: "Corte", serviceValue: 100, issValue: 5, xmlContent: null, pdfUrl: null,
    idempotencyKey: null, errorMessage: null, issuedAt: null, canceledAt: null, cancelReason: null,
    createdAt: new Date(), updatedAt: new Date(), ...over,
  };
}

describe("InvoiceUseCases", () => {
  let repo: Record<string, ReturnType<typeof vi.fn>>;
  let uc: InvoiceUseCases;

  beforeEach(() => {
    repo = {
      getSettings: vi.fn().mockResolvedValue(settings),
      reserveNumber: vi.fn().mockResolvedValue(1),
      create: vi.fn().mockImplementation(async (d) => makeInvoice(d)),
      update: vi.fn().mockImplementation(async (_id, d) => makeInvoice(d)),
      findById: vi.fn(),
      findByIdempotencyKey: vi.fn().mockResolvedValue(null),
      saveCertificate: vi.fn().mockResolvedValue(settings),
    };
    uc = new InvoiceUseCases(repo as unknown as InvoiceRepository);
  });

  it("emite nota autorizada com número e ISS calculado", async () => {
    const out = await uc.issue("b1", {
      recipientName: "Ana", recipientDoc: "12345678901", description: "Corte", serviceValue: 100,
    });
    expect(repo.create.mock.calls[0][0].issValue).toBe(5);
    expect(out.status).toBe("AUTHORIZED");
    expect(out.number).toBe("000001");
    expect(out.hasXml).toBe(true);
  });

  it("é idempotente quando a chave já existe", async () => {
    repo.findByIdempotencyKey.mockResolvedValue(makeInvoice({ status: "AUTHORIZED" }));
    await uc.issue("b1", {
      recipientName: "Ana", recipientDoc: "12345678901", description: "x", serviceValue: 10,
      idempotencyKey: "chave-123456",
    });
    expect(repo.create).not.toHaveBeenCalled();
  });

  it("recusa emitir sem configuração ou com emissão desativada", async () => {
    repo.getSettings.mockResolvedValue(null);
    await expect(uc.issue("b1", { recipientName: "A", recipientDoc: "12345678901", description: "x", serviceValue: 1 }))
      .rejects.toMatchObject({ statusCode: 400 });
    repo.getSettings.mockResolvedValue({ ...settings, enabled: false });
    await expect(uc.issue("b1", { recipientName: "A", recipientDoc: "12345678901", description: "x", serviceValue: 1 }))
      .rejects.toMatchObject({ statusCode: 400 });
  });

  it("marca ERROR quando o provedor real não está implementado", async () => {
    repo.getSettings.mockResolvedValue({ ...settings, provider: "NOTAAS" });
    const out = await uc.issue("b1", { recipientName: "A", recipientDoc: "12345678901", description: "x", serviceValue: 1 });
    expect(out.status).toBe("ERROR");
    expect(out.errorMessage).toMatch(/Notaas/);
  });

  it("só cancela notas autorizadas", async () => {
    repo.findById.mockResolvedValue(makeInvoice({ status: "ERROR" }));
    await expect(uc.cancel("b1", "i1", "motivo com mais de quinze")).rejects.toMatchObject({ statusCode: 400 });
    repo.findById.mockResolvedValue(makeInvoice({ status: "AUTHORIZED", number: "000001" }));
    const out = await uc.cancel("b1", "i1", "motivo com mais de quinze");
    expect(out.status).toBe("CANCELED");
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
    const saved = repo.saveCertificate.mock.calls[0][1];
    expect(saved.certificateEnc).not.toContain("eA=="); // não é base64 puro
  });

  it("gera PDF válido", () => {
    const pdf = buildSimplePdf(["Olá (teste)"]).toString("latin1");
    expect(pdf.startsWith("%PDF-1.4")).toBe(true);
    expect(pdf.trimEnd().endsWith("%%EOF")).toBe(true);
  });
});
