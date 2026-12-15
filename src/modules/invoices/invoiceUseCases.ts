import { AppError } from "@/shared/errors/AppError";
import { encrypt, decrypt } from "@/shared/utils/encryption";
import type { Prisma, TaxInvoice, TaxInvoiceSettings, TaxInvoiceStatus } from "@prisma/client";
import { InvoiceRepository } from "./invoiceRepository";
import { resolveInvoiceProvider, type ProviderSettings } from "./providers";
import { buildSimplePdf } from "./minimalPdf";
import type {
  FiscalSettingsInput,
  FrontInvoiceStatus,
  IssueInvoiceInput,
  ListInvoicesQuery,
} from "./invoiceSchema";

const MAX_CERT_BYTES = 512 * 1024;

/** Banco → front. ERROR vira REJECTED (a tela mostra o motivo e oferece reemitir). */
const STATUS_TO_FRONT: Record<TaxInvoiceStatus, FrontInvoiceStatus> = {
  PENDING: "DRAFT",
  PROCESSING: "PROCESSING",
  AUTHORIZED: "ISSUED",
  REJECTED: "REJECTED",
  ERROR: "REJECTED",
  CANCELED: "CANCELED",
};

/** Front → banco (usado nos filtros da listagem). */
const STATUS_FROM_FRONT: Record<FrontInvoiceStatus, TaxInvoiceStatus[]> = {
  DRAFT: ["PENDING"],
  PROCESSING: ["PROCESSING"],
  ISSUED: ["AUTHORIZED"],
  REJECTED: ["REJECTED", "ERROR"],
  CANCELED: ["CANCELED"],
};

const toCents = (reais: number) => Math.round(reais * 100);

export function toSettingsDto(s: TaxInvoiceSettings | null) {
  const hasCertificate = Boolean(s?.certificateEnc);
  let integrationStatus: "NOT_CONFIGURED" | "IN_REVIEW" | "ACTIVE" = "NOT_CONFIGURED";
  if (s?.enabled) {
    // Provedor real sem certificado ainda não pode emitir: fica "em análise".
    integrationStatus = s.provider === "SIMULATED" || hasCertificate ? "ACTIVE" : "IN_REVIEW";
  }
  return {
    legalName: s?.legalName ?? "",
    cnpj: s?.cnpj ?? "",
    municipalRegistration: s?.municipalRegistration ?? "",
    taxRegime: (s?.taxRegime as FiscalRegime | null) ?? "SIMPLES_NACIONAL",
    serviceCode: s?.serviceCode ?? "",
    issRate: s ? Number(s.issRate) : 0,
    city: s?.city ?? "",
    state: s?.state ?? "",
    integrationStatus,
    certificateUploaded: hasCertificate,
    // Ler a validade exigiria interpretar o PKCS#12; por ora não é extraída.
    certificateExpiresAt: null as string | null,
    // Extras úteis (o front ignora): provedor e ambiente atuais.
    enabled: s?.enabled ?? false,
    provider: s?.provider ?? "SIMULATED",
    environment: s?.environment ?? "HOMOLOGATION",
    certificateFileName: s?.certificateFileName ?? null,
  };
}

type FiscalRegime = "MEI" | "SIMPLES_NACIONAL" | "LUCRO_PRESUMIDO" | "LUCRO_REAL";

interface StoredItem {
  description: string;
  quantity: number;
  unitAmountCents: number;
}

function readItems(i: TaxInvoice): StoredItem[] {
  if (Array.isArray(i.items) && i.items.length > 0) return i.items as unknown as StoredItem[];
  // Notas criadas antes dos itens existirem: um item único com o total.
  return [{ description: i.description, quantity: 1, unitAmountCents: toCents(Number(i.serviceValue)) }];
}

export function toInvoiceDto(i: TaxInvoice) {
  const status = STATUS_TO_FRONT[i.status];
  const hasPdf = Boolean(i.pdfUrl) || i.status === "AUTHORIZED" || i.status === "CANCELED";
  const failed = i.status === "REJECTED" || i.status === "ERROR";
  return {
    id: i.id,
    number: i.number,
    status,
    customerName: i.recipientName,
    customerDocument: i.recipientDoc,
    customerEmail: i.recipientEmail,
    items: readItems(i),
    totalCents: toCents(Number(i.serviceValue)),
    issuedAt: i.issuedAt,
    createdAt: i.createdAt,
    rejectionReason: failed ? i.errorMessage : null,
    cancelReason: i.cancelReason,
    // Endpoints autenticados; o front baixa via `invoicesApi.download`.
    pdfUrl: hasPdf ? `/api/invoices/${i.id}/pdf` : null,
    xmlUrl: i.xmlContent ? `/api/invoices/${i.id}/xml` : null,
    appointmentId: i.appointmentId,
  };
}

/** Início do mês corrente no fuso de Brasília (UTC-3), em UTC. */
export function startOfMonthBrt(now = new Date()): Date {
  const brt = new Date(now.getTime() - 3 * 60 * 60 * 1000);
  return new Date(Date.UTC(brt.getUTCFullYear(), brt.getUTCMonth(), 1, 3));
}

export class InvoiceUseCases {
  constructor(private repo = new InvoiceRepository()) {}

  async getSettings(barbershopId: string) {
    return toSettingsDto(await this.repo.getSettings(barbershopId));
  }

  async updateSettings(barbershopId: string, input: FiscalSettingsInput) {
    const current = await this.repo.getSettings(barbershopId);
    const saved = await this.repo.upsertSettings(barbershopId, {
      enabled: input.enabled ?? current?.enabled ?? true,
      provider: input.provider ?? current?.provider ?? "SIMULATED",
      environment: input.environment ?? current?.environment ?? "HOMOLOGATION",
      cnpj: input.cnpj,
      legalName: input.legalName,
      municipalRegistration: input.municipalRegistration || null,
      serviceCode: input.serviceCode || null,
      taxRegime: input.taxRegime,
      city: input.city || null,
      state: input.state,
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
    const [{ records, total }, summary] = await Promise.all([
      this.repo.list(barbershopId, {
        statuses: q.status ? STATUS_FROM_FRONT[q.status] : undefined,
        createdFrom: q.from ? new Date(`${q.from.slice(0, 10)}T00:00:00.000-03:00`) : undefined,
        createdTo: q.to ? new Date(`${q.to.slice(0, 10)}T23:59:59.999-03:00`) : undefined,
        search: q.search || undefined,
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      this.repo.summary(barbershopId, startOfMonthBrt()),
    ]);
    return {
      items: records.map(toInvoiceDto),
      total,
      page: q.page,
      pageSize: q.pageSize,
      summary: {
        issuedMonthCents: toCents(summary.issuedMonthValue),
        issuedMonthCount: summary.issuedMonthCount,
        pendingCount: summary.pendingCount,
        rejectedCount: summary.rejectedCount,
      },
    };
  }

  async get(barbershopId: string, id: string) {
    return toInvoiceDto(await this.mustFind(barbershopId, id));
  }

  async issue(barbershopId: string, input: IssueInvoiceInput, idempotencyKey?: string | null) {
    const key = idempotencyKey?.trim().slice(0, 100) || null;
    if (key) {
      const existing = await this.repo.findByIdempotencyKey(barbershopId, key);
      if (existing) return toInvoiceDto(existing);
    }
    const settings = await this.requireEnabledSettings(barbershopId);

    const totalCents = input.items.reduce((sum, it) => sum + it.quantity * it.unitAmountCents, 0);
    const issCents = Math.round((totalCents * Number(settings.issRate)) / 100);
    const description = input.items
      .map((it) => (it.quantity > 1 ? `${it.quantity}x ${it.description}` : it.description))
      .join("; ")
      .slice(0, 1000);

    let invoice: TaxInvoice;
    try {
      invoice = await this.repo.create({
        barbershopId,
        appointmentId: input.appointmentId ?? null,
        recipientName: input.customerName,
        recipientDoc: input.customerDocument ?? null,
        recipientEmail: input.customerEmail ?? null,
        description,
        items: input.items as unknown as Prisma.InputJsonValue,
        serviceValue: totalCents / 100,
        issValue: issCents / 100,
        idempotencyKey: key,
        status: "PROCESSING",
      });
    } catch (err) {
      // Duplo clique simultâneo: a chave única barrou o segundo insert; devolve a nota do primeiro.
      if (key && (err as { code?: string }).code === "P2002") {
        const existing = await this.repo.findByIdempotencyKey(barbershopId, key);
        if (existing) return toInvoiceDto(existing);
      }
      throw err;
    }
    return toInvoiceDto(await this.runIssue(settings, invoice));
  }

  /** Reprocessa a emissão de uma nota que falhou, foi rejeitada ou ficou pendente. */
  async reissue(barbershopId: string, id: string) {
    const invoice = await this.mustFind(barbershopId, id);
    if (!["ERROR", "REJECTED", "PENDING", "PROCESSING"].includes(invoice.status)) {
      throw new AppError("Só é possível reemitir notas com erro, rejeitadas ou pendentes.", 400);
    }
    const settings = await this.requireEnabledSettings(barbershopId);
    const updated = await this.repo.update(invoice.id, { status: "PROCESSING", errorMessage: null });
    return toInvoiceDto(await this.runIssue(settings, updated));
  }

  /** Envio da nota ao cliente. Valida o pedido; os canais de entrega ainda não estão ligados. */
  async resend(barbershopId: string, id: string, channel: "EMAIL" | "WHATSAPP"): Promise<never> {
    const invoice = await this.mustFind(barbershopId, id);
    if (invoice.status !== "AUTHORIZED") {
      throw new AppError("Só é possível enviar notas emitidas.", 400);
    }
    if (channel === "EMAIL" && !invoice.recipientEmail) {
      throw new AppError("Esta nota não tem e-mail do cliente cadastrado.", 400);
    }
    throw new AppError(
      channel === "EMAIL"
        ? "O envio da nota por e-mail ainda não está disponível. Baixe o PDF e envie ao cliente."
        : "O envio da nota por WhatsApp ainda não está disponível. Baixe o PDF e envie ao cliente.",
      501
    );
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
      `Tomador: ${invoice.recipientName} (${invoice.recipientDoc ?? "consumidor final"})`,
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
        recipientDoc: invoice.recipientDoc ?? "",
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
