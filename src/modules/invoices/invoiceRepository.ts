import { accountingFilter } from "./accountingFilter";
import { prisma } from "@/libs/prismaClient";
import type { Prisma, TaxInvoiceProviderKind, TaxInvoiceStatus } from "@prisma/client";

export interface InvoiceListFilters {
  /** Status do banco (o use case traduz os status do front). */
  statuses?: TaxInvoiceStatus[];
  /** Só notas com pedido de cancelamento pendente de decisão (filtro da lista). */
  cancelPending?: boolean;
  accounting?: boolean;
  createdFrom?: Date;
  createdTo?: Date;
  search?: string;
  skip: number;
  take: number;
}

/** Reenvios permitidos por nota, por canal, dentro da janela de 24 h (limite 429). */
export const RESEND_LIMIT_PER_CHANNEL = 5;
/** Janela do limite de reenvios (ms): rolante a partir do primeiro reenvio do período. */
export const RESEND_WINDOW_MS = 24 * 60 * 60 * 1000;

export class InvoiceRepository {
  appointment(barbershopId: string, id: string) {
    return prisma.appointment.findFirst({
      where: { barbershopId, id },
      select: {
        serviceId: true,
        status: true,
        finalPrice: true,
        items: { where: { barbershopId }, select: { serviceId: true } },
      },
    });
  }
  async checkServices(barbershopId: string, ids: string[]) {
    const distinct = [...new Set(ids)];
    return (
      (await prisma.service.count({ where: { barbershopId, id: { in: distinct } } })) ===
      distinct.length
    );
  }
  activeAppointment(barbershopId: string, appointmentId: string) {
    return prisma.taxInvoice.findFirst({
      where: {
        barbershopId,
        appointmentId,
        status: { not: "CANCELED" },
        OR: [{ externalId: null }, { NOT: { externalId: { startsWith: "SIM-" } } }],
      },
    });
  }
  getSettings(barbershopId: string) {
    return prisma.taxInvoiceSettings.findUnique({ where: { barbershopId } });
  }

  upsertSettings(
    barbershopId: string,
    data: Omit<Prisma.TaxInvoiceSettingsUncheckedCreateInput, "barbershopId">,
    expected?: Date
  ) {
    if (expected)
      return prisma.taxInvoiceSettings.update({
        where: { barbershopId, updatedAt: expected },
        data,
      });
    return prisma.taxInvoiceSettings.create({ data: { ...data, barbershopId } });
  }

  saveCertificate(
    barbershopId: string,
    data: {
      certificateEnc: string;
      certificatePasswordEnc: string;
      certificateFileName: string;
      certificateExpiresAt: Date;
    },
    expected: { cnpj: string; provider: TaxInvoiceProviderKind; updatedAt: Date }
  ) {
    return prisma.taxInvoiceSettings.update({
      where: { barbershopId, ...expected },
      data: { ...data, certificateUploadedAt: new Date() },
    });
  }

  /** Guarda a validade calculada na leitura de um certificado antigo (sem data gravada). */
  setCertificateExpiresAt(barbershopId: string, certificateExpiresAt: Date) {
    return prisma.taxInvoiceSettings.update({
      where: { barbershopId },
      data: { certificateExpiresAt },
    });
  }

  /** Reserva atomicamente o próximo número sequencial e devolve o número reservado. */
  async reserveNumber(barbershopId: string): Promise<number> {
    const updated = await prisma.taxInvoiceSettings.update({
      where: { barbershopId },
      data: { nextNumber: { increment: 1 } },
      select: { nextNumber: true },
    });
    return updated.nextNumber - 1;
  }

  findByIdempotencyKey(barbershopId: string, idempotencyKey: string) {
    return prisma.taxInvoice.findUnique({
      where: { barbershopId_idempotencyKey: { barbershopId, idempotencyKey } },
    });
  }

  /**
   * Busca sem escopo de tenant — SÓ para o webhook do provedor e o job de reconciliação,
   * que não têm usuário logado. O tenant vem do próprio registro encontrado.
   */
  findByExternalId(externalId: string) {
    return prisma.taxInvoice.findFirst({ where: { externalId } });
  }

  findAnyById(id: string) {
    return prisma.taxInvoice.findUnique({ where: { id } });
  }

  /**
   * Notas reais (não simuladas) que ainda dependem do provedor: emissão em andamento ou
   * cancelamento aguardando decisão. Base do job de reconciliação (rede de segurança do webhook).
   * `olderThan` evita competir com a emissão que acabou de ser enviada.
   */
  findSyncCandidates(olderThan: Date, take: number, afterId?: string) {
    return prisma.taxInvoice.findMany({
      where: {
        externalId: { not: null },
        NOT: { externalId: { startsWith: "SIM-" } },
        updatedAt: { lt: olderThan },
        ...(afterId ? { id: { gt: afterId } } : {}),
        OR: [{ status: "PROCESSING" }, { status: "AUTHORIZED", cancelRequestedAt: { not: null } }],
      },
      orderBy: { id: "asc" },
      take,
    });
  }

  create(data: Prisma.TaxInvoiceUncheckedCreateInput) {
    return prisma.taxInvoice.create({ data });
  }

  findById(barbershopId: string, id: string) {
    return prisma.taxInvoice.findFirst({ where: { id, barbershopId } });
  }

  update(
    id: string,
    data: Prisma.TaxInvoiceUncheckedUpdateInput,
    expected?: { status: TaxInvoiceStatus; providerAttempt: number; externalId?: null }
  ) {
    return prisma.taxInvoice.update({ where: { ...expected, id }, data });
  }

  /** WhatsApp do dono: o número verificado no bot do dono; sem ele, o do salão. */
  async findOwnerPhone(barbershopId: string): Promise<string | null> {
    const shop = await prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: { whatsapp: true },
    });
    // Números extras não recebem no lugar do principal.
    if (shop?.whatsapp) return shop.whatsapp;
    const link = await prisma.ownerBotLink.findFirst({
      where: {
        barbershopId,
        revokedAt: null,
        user: { barbershopId, role: "OWNER", active: true, deletedAt: null },
      },
      orderBy: { linkedAt: "desc" },
      select: { normalizedPhone: true },
    });
    return link?.normalizedPhone ?? null;
  }

  /**
   * Telefone do cliente dos agendamentos ligados às notas — origem do destinatário
   * padrão do reenvio por WhatsApp (a nota não guarda telefone).
   */
  async findAppointmentPhones(
    barbershopId: string,
    appointmentIds: Array<string | null>
  ): Promise<Map<string, string>> {
    const ids = [...new Set(appointmentIds.filter((v): v is string => Boolean(v)))];
    if (ids.length === 0) return new Map();
    const rows = await prisma.appointment.findMany({
      where: { barbershopId, id: { in: ids } },
      select: { id: true, whatsapp: true },
    });
    return new Map(
      rows.filter((r) => r.whatsapp.trim()).map((r) => [r.id, r.whatsapp.trim()] as const)
    );
  }

  /**
   * Nome do salão (primeira linha da legenda do WhatsApp). Sem nome a linha é
   * simplesmente omitida na mensagem.
   */
  async getShopName(barbershopId: string): Promise<string | null> {
    const shop = await prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: { name: true },
    });
    return shop?.name?.trim() || null;
  }

  /**
   * Consome uma vaga de reenvio do canal na janela de 24 h. Chamado ANTES do envio
   * para não disparar em excesso; devolve false quando o limite foi atingido (429).
   * Janela expirada zera os contadores; cada sentença é atômica no Postgres.
   */
  async reserveResend(
    barbershopId: string,
    id: string,
    channel: "EMAIL" | "WHATSAPP"
  ): Promise<boolean> {
    const now = new Date();
    const windowStart = new Date(now.getTime() - RESEND_WINDOW_MS);
    await prisma.taxInvoice.updateMany({
      where: {
        id,
        barbershopId,
        OR: [{ resendWindowStartedAt: null }, { resendWindowStartedAt: { lt: windowStart } }],
      },
      data: { resendWindowStartedAt: now, resendEmailCount: 0, resendWhatsAppCount: 0 },
    });
    const field = channel === "EMAIL" ? "resendEmailCount" : "resendWhatsAppCount";
    const reserved = await prisma.taxInvoice.updateMany({
      where: { id, barbershopId, [field]: { lt: RESEND_LIMIT_PER_CHANNEL } },
      data: { [field]: { increment: 1 } },
    });
    return reserved.count === 1;
  }

  async list(barbershopId: string, f: InvoiceListFilters) {
    const where: Prisma.TaxInvoiceWhereInput = { barbershopId };
    if (f.cancelPending) {
      // Filtro "Cancelamento pendente": emitidas com pedido aguardando a decisão do município.
      where.status = "AUTHORIZED";
      where.cancelRequestedAt = { not: null };
    } else if (f.statuses?.length) where.status = { in: f.statuses };
    if (f.accounting && f.createdFrom && f.createdTo && !f.search) {
      Object.assign(
        where,
        accountingFilter(barbershopId, f.createdFrom, new Date(f.createdTo.getTime() + 1))
      );
    } else if (f.createdFrom || f.createdTo) {
      where.createdAt = {
        ...(f.createdFrom ? { gte: f.createdFrom } : {}),
        ...(f.createdTo ? { lte: f.createdTo } : {}),
      };
    }
    if (f.search) {
      const digits = f.search.toUpperCase().replace(/[^A-Z0-9]/g, "");
      where.OR = [
        { recipientName: { contains: f.search, mode: "insensitive" } },
        { number: { contains: f.search } },
        ...(digits ? [{ recipientDoc: { contains: digits } }] : []),
      ];
    }
    const [records, total] = await Promise.all([
      prisma.taxInvoice.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: f.skip,
        take: f.take,
      }),
      prisma.taxInvoice.count({ where }),
    ]);
    return { records, total };
  }

  /** Totais dos cards do topo da tela (independem dos filtros da listagem). */
  async summary(barbershopId: string, monthStart: Date) {
    const [issued, pendingCount, rejectedCount] = await Promise.all([
      prisma.taxInvoice.aggregate({
        where: {
          barbershopId,
          status: "AUTHORIZED",
          NOT: { externalId: { startsWith: "SIM-" } },
          fiscalSnapshot: { path: ["environment"], equals: "PRODUCTION" },
          issuedAt: { gte: monthStart },
        },
        _sum: { serviceValue: true },
        _count: { _all: true },
      }),
      prisma.taxInvoice.count({
        where: { barbershopId, status: { in: ["PENDING", "PROCESSING"] } },
      }),
      prisma.taxInvoice.count({ where: { barbershopId, status: { in: ["REJECTED", "ERROR"] } } }),
    ]);
    return {
      issuedMonthValue: Number(issued._sum.serviceValue ?? 0),
      issuedMonthCount: issued._count._all,
      pendingCount,
      rejectedCount,
    };
  }
}
