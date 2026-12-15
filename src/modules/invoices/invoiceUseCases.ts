import { AppError } from "@/shared/errors/AppError";
import { encrypt, decrypt } from "@/shared/utils/encryption";
import type { TaxInvoice, TaxInvoiceSettings } from "@prisma/client";
import { InvoiceRepository } from "./invoiceRepository";
import { resolveInvoiceProvider, type ProviderSettings } from "./providers";
import { buildSimplePdf } from "./minimalPdf";
import type { FiscalSettingsInput, IssueInvoiceInput, ListInvoicesQuery } from "./invoiceSchema";

const MAX_CERT_BYTES = 512 * 1024;

export function toSettingsDto(s: TaxInvoiceSettings | null) {
  if (!s) return null;
  return {
    id: s.id,
    enabled: s.enabled,
    provider: s.provider,
    environment: s.environment,
    cnpj: s.cnpj,
    legalName: s.legalName,
    municipalRegistration: s.municipalRegistration,
    serviceCode: s.serviceCode,
    issRate: Number(s.issRate),
    hasCertificate: Boolean(s.certificateEnc),
    certificateFileName: s.certificateFileName,
    certificateUploadedAt: s.certificateUploadedAt,
    updatedAt: s.updatedAt,
  };
}

export function toInvoiceDto(i: TaxInvoice) {
  return {
    id: i.id,
    appointmentId: i.appointmentId,
    number: i.number,
    protocol: i.protocol,
    status: i.status,
    recipientName: i.recipientName,
    recipientDoc: i.recipientDoc,
    recipientEmail: i.recipientEmail,
    description: i.description,
    serviceValue: Number(i.serviceValue),
    issValue: Number(i.issValue),
    hasPdf: Boolean(i.pdfUrl) || i.status === "AUTHORIZED" || i.status === "CANCELED",
    hasXml: Boolean(i.xmlContent),
    errorMessage: i.errorMessage,
    issuedAt: i.issuedAt,
    canceledAt: i.canceledAt,
    cancelReason: i.cancelReason,
    createdAt: i.createdAt,
  };
}

export class InvoiceUseCases {
  constructor(private repo = new InvoiceRepository()) {}

  async getSettings(barbershopId: string) {
    return toSettingsDto(await this.repo.getSettings(barbershopId));
  }

  async updateSettings(barbershopId: string, input: FiscalSettingsInput) {
    const saved = await this.repo.upsertSettings(barbershopId, {
      enabled: input.enabled,
      provider: input.provider,
      environment: input.environment,
      cnpj: input.cnpj,
      legalName: input.legalName ?? null,
      municipalRegistration: input.municipalRegistration ?? null,
      serviceCode: input.serviceCode ?? null,
      issRate: input.issRate,
    });
    return toSettingsDto(saved);
  }

  async uploadCertificate(barbershopId: string, file: { filename: string; buffer: Buffer }, password: string) {
    const settings = await this.repo.getSettings(barbershopId);
    if (!settings) throw new AppError("Salve a configuração fiscal antes de enviar o certificado.", 400);
    if (!/\.(pfx|p12)$/i.test(file.filename)) {
      throw new AppError("O certificado deve ser um arquivo .pfx ou .p12.", 400);
    }
    if (file.buffer.length === 0 || file.buffer.length > MAX_CERT_BYTES) {
      throw new AppError("Arquivo de certificado inválido ou grande demais (máx. 512 KB).", 400);
    }
    if (!password) throw new AppError("Informe a senha do certificado.", 400);

    const saved = await this.repo.saveCertificate(barbershopId, {
      certificateEnc: encrypt(file.buffer.toString("base64")),
      certificatePasswordEnc: encrypt(password),
      certificateFileName: file.filename.slice(0, 200),
    });
    return toSettingsDto(saved);
  }

  async list(barbershopId: string, q: ListInvoicesQuery) {
    const { records, total } = await this.repo.list(barbershopId, {
      status: q.status,
      skip: (q.page - 1) * q.limit,
      take: q.limit,
    });
    return { records: records.map(toInvoiceDto), total };
  }

  async get(barbershopId: string, id: string) {
    return toInvoiceDto(await this.mustFind(barbershopId, id));
  }

  async issue(barbershopId: string, input: IssueInvoiceInput) {
    if (input.idempotencyKey) {
      const existing = await this.repo.findByIdempotencyKey(barbershopId, input.idempotencyKey);
      if (existing) return toInvoiceDto(existing);
    }
    const settings = await this.requireEnabledSettings(barbershopId);
    const issValue = Math.round(input.serviceValue * Number(settings.issRate)) / 100;

    const invoice = await this.repo.create({
      barbershopId,
      appointmentId: input.appointmentId ?? null,
      recipientName: input.recipientName,
      recipientDoc: input.recipientDoc,
      recipientEmail: input.recipientEmail ?? null,
      description: input.description,
      serviceValue: input.serviceValue,
      issValue,
      idempotencyKey: input.idempotencyKey ?? null,
      status: "PROCESSING",
    });
    return toInvoiceDto(await this.runIssue(settings, invoice));
  }

  /** Reprocessa a emissão de uma nota que falhou, foi rejeitada ou ficou pendente. */
  async resend(barbershopId: string, id: string) {
    const invoice = await this.mustFind(barbershopId, id);
    if (!["ERROR", "REJECTED", "PENDING", "PROCESSING"].includes(invoice.status)) {
      throw new AppError("Só é possível reenviar notas com erro, rejeitadas ou pendentes.", 400);
    }
    const settings = await this.requireEnabledSettings(barbershopId);
    const updated = await this.repo.update(invoice.id, { status: "PROCESSING", errorMessage: null });
    return toInvoiceDto(await this.runIssue(settings, updated));
  }

  async cancel(barbershopId: string, id: string, reason: string) {
    const invoice = await this.mustFind(barbershopId, id);
    if (invoice.status === "CANCELED") throw new AppError("Nota já cancelada.", 400);
    if (invoice.status !== "AUTHORIZED") {
      throw new AppError("Só é possível cancelar notas autorizadas.", 400);
    }
    const settings = await this.requireEnabledSettings(barbershopId);
    const provider = resolveInvoiceProvider(settings.provider);
    const result = await provider.cancel(
      this.providerSettings(settings, 0),
      { id: invoice.id, externalId: invoice.externalId, number: invoice.number },
      reason
    );
    if (!result.canceled) {
      throw new AppError(result.errorMessage || "O provedor recusou o cancelamento.", 422);
    }
    const updated = await this.repo.update(invoice.id, {
      status: "CANCELED",
      canceledAt: new Date(),
      cancelReason: reason,
    });
    return toInvoiceDto(updated);
  }

  async getXml(barbershopId: string, id: string): Promise<string> {
    const invoice = await this.mustFind(barbershopId, id);
    if (!invoice.xmlContent) throw new AppError("XML indisponível para esta nota.", 404);
    return invoice.xmlContent;
  }

  async getPdf(barbershopId: string, id: string): Promise<{ redirectUrl?: string; buffer?: Buffer }> {
    const invoice = await this.mustFind(barbershopId, id);
    if (invoice.pdfUrl) return { redirectUrl: invoice.pdfUrl };
    if (invoice.status !== "AUTHORIZED" && invoice.status !== "CANCELED") {
      throw new AppError("PDF indisponível: a nota ainda não foi autorizada.", 404);
    }
    const lines = [
      `NFS-e ${invoice.number ?? ""}${invoice.status === "CANCELED" ? " (CANCELADA)" : ""}`,
      `Protocolo: ${invoice.protocol ?? "-"}`,
      `Emitida em: ${invoice.issuedAt?.toISOString() ?? "-"}`,
      `Tomador: ${invoice.recipientName} (${invoice.recipientDoc})`,
      `Servico: ${invoice.description}`,
      `Valor: R$ ${Number(invoice.serviceValue).toFixed(2)}  ISS: R$ ${Number(invoice.issValue).toFixed(2)}`,
      "Documento auxiliar gerado pelo sistema (sem valor fiscal se o provedor for simulado).",
    ];
    return { buffer: buildSimplePdf(lines) };
  }

  // ───────────────────────── internos ─────────────────────────

  private async mustFind(barbershopId: string, id: string) {
    const invoice = await this.repo.findById(barbershopId, id);
    if (!invoice) throw new AppError("Nota fiscal não encontrada.", 404);
    return invoice;
  }

  private async requireEnabledSettings(barbershopId: string) {
    const settings = await this.repo.getSettings(barbershopId);
    if (!settings) throw new AppError("Configure os dados fiscais antes de emitir notas.", 400);
    if (!settings.enabled) throw new AppError("A emissão de notas está desativada na configuração fiscal.", 400);
    if (settings.provider !== "SIMULATED" && settings.environment === "PRODUCTION" && !settings.certificateEnc) {
      throw new AppError("Envie o certificado digital antes de emitir em produção.", 400);
    }
    return settings;
  }

  private providerSettings(s: TaxInvoiceSettings, sequenceNumber: number): ProviderSettings {
    return {
      cnpj: s.cnpj,
      legalName: s.legalName,
      municipalRegistration: s.municipalRegistration,
      serviceCode: s.serviceCode,
      issRate: Number(s.issRate),
      environment: s.environment,
      sequenceNumber,
      certificatePfxBase64: s.certificateEnc ? decrypt(s.certificateEnc) : null,
      certificatePassword: s.certificatePasswordEnc ? decrypt(s.certificatePasswordEnc) : null,
    };
  }

  private async runIssue(settings: TaxInvoiceSettings, invoice: TaxInvoice): Promise<TaxInvoice> {
    const provider = resolveInvoiceProvider(settings.provider);
    const sequence = await this.repo.reserveNumber(settings.barbershopId);
    try {
      const result = await provider.issue(this.providerSettings(settings, sequence), {
        id: invoice.id,
        recipientName: invoice.recipientName,
        recipientDoc: invoice.recipientDoc,
        recipientEmail: invoice.recipientEmail,
        description: invoice.description,
        serviceValue: Number(invoice.serviceValue),
        issValue: Number(invoice.issValue),
      });
      return await this.repo.update(invoice.id, {
        status: result.status,
        number: result.number ?? null,
        externalId: result.externalId ?? null,
        protocol: result.protocol ?? null,
        xmlContent: result.xmlContent ?? null,
        pdfUrl: result.pdfUrl ?? null,
        errorMessage: result.errorMessage ?? null,
        issuedAt: result.status === "AUTHORIZED" ? new Date() : null,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Falha ao emitir a nota.";
      return this.repo.update(invoice.id, { status: "ERROR", errorMessage: message.slice(0, 1000) });
    }
  }
}
