import { AppError } from "@/shared/errors/AppError";
import { InvoiceUseCases, toInvoiceDto } from "@/modules/invoices/invoiceUseCases";
import { issueInvoiceSchema, type FrontInvoiceStatus } from "@/modules/invoices/invoiceSchema";

/**
 * Ações de nota fiscal (NFS-e) do assistente do dono.
 *
 * Camada fina sobre `InvoiceUseCases`: o bot não replica regra fiscal, só
 * decide O QUE pedir. Regras próprias do bot:
 * - emissão sempre como consumidor final (sem CPF/CNPJ);
 * - um único item, com valor igual ao cobrado no atendimento (`finalPrice`);
 * - combo, fiado e pacote ficam de fora e seguem para o painel (mesmas exclusões
 *   da emissão automática do `fiscalWorker`).
 */

type Actor = { userId: string; role: string; barbershopId: string };

type InvoiceDto = ReturnType<typeof toInvoiceDto>;

/** Visão enxuta da nota: sem CPF/CNPJ e sem e-mail (dados pessoais ficam no painel). */
export type OwnerBotInvoice = {
  id: string;
  number: string | null;
  status: FrontInvoiceStatus;
  customerName: string;
  customerPhone: string | null;
  hasCustomerEmail: boolean;
  totalCents: number;
  issuedAt: Date | null;
  createdAt: Date;
  rejectionReason: string | null;
  pendingNotice: string | null;
  cancelPending: boolean;
  cancelStage: "REQUESTED" | "ANALYSIS" | null;
  appointmentId: string | null;
  homologation: boolean;
};

/** Atendimentos que o bot não emite: combo, fiado (ainda não pago) e pacote. */
export type InvoiceBlockReason = "COMBO" | "FIADO" | "PACKAGE";

/** Prontidão da configuração fiscal para emitir (mesmas regras do use case). */
export type OwnerBotFiscalReadiness =
  { ready: true } | { ready: false; reason: "DISABLED" | "MISSING_KEY" | "CERTIFICATE_EXPIRED" };

/** Atendimento concluído que pode (ou não) virar nota. */
export type OwnerBotInvoiceable = {
  id: string;
  customerName: string;
  serviceName: string;
  valueCents: number;
  completedAt: Date;
  /** Motivo pelo qual o bot não emite (vai para o painel); `null` = pode emitir. */
  blocked: InvoiceBlockReason | null;
  /** Já existe nota não cancelada para o atendimento. */
  invoiced: boolean;
};

export type OwnerBotResendChannel = "WHATSAPP" | "EMAIL";

export interface OwnerBotInvoiceActions {
  listInvoices(
    barbershopId: string,
    query: { statuses?: FrontInvoiceStatus[]; limit: number }
  ): Promise<{
    items: OwnerBotInvoice[];
    summary: {
      issuedMonthCents: number;
      issuedMonthCount: number;
      pendingCount: number;
      rejectedCount: number;
    };
  }>;
  getInvoice(barbershopId: string, id: string): Promise<OwnerBotInvoice>;
  /** `windowDays`: janela de busca (padrão 30 dias). */
  listInvoiceable(
    barbershopId: string,
    limit: number,
    windowDays?: number
  ): Promise<OwnerBotInvoiceable[]>;
  getFiscalReadiness(barbershopId: string): Promise<OwnerBotFiscalReadiness>;
  getInvoiceable(barbershopId: string, appointmentId: string): Promise<OwnerBotInvoiceable | null>;
  issueInvoice(
    appointmentId: string,
    actor: Actor,
    idempotencyKey: string
  ): Promise<OwnerBotInvoice>;
  cancelInvoice(id: string, reason: string, actor: Actor): Promise<OwnerBotInvoice>;
  reissueInvoice(id: string, actor: Actor): Promise<OwnerBotInvoice>;
  resendInvoice(
    id: string,
    channel: OwnerBotResendChannel,
    actor: Actor,
    to?: string
  ): Promise<{ channel: OwnerBotResendChannel; sent?: boolean }>;
}

/** Linha do atendimento lida do banco para decidir a emissão. */
export type InvoiceableRow = {
  id: string;
  status: string;
  customerName: string;
  finalPrice: number | null;
  completedAt: Date | null;
  serviceId: string;
  serviceName: string;
  comboId: string | null;
  paymentMethod: string | null;
  clientPackageId: string | null;
  itemKinds: string[];
  itemNames: string[];
  timezone: string;
};

export interface OwnerBotInvoiceDb {
  completedSince(barbershopId: string, since: Date, limit: number): Promise<InvoiceableRow[]>;
  appointment(barbershopId: string, id: string): Promise<InvoiceableRow | null>;
  /** Ids (entre os informados) que já têm nota não cancelada. */
  invoicedAppointmentIds(barbershopId: string, ids: string[]): Promise<Set<string>>;
}

type UseCasesLike = Pick<
  InvoiceUseCases,
  "list" | "get" | "issue" | "cancel" | "reissue" | "resend" | "getSettings"
>;

export const INVOICEABLE_WINDOW_DAYS = 30;
/** Teto da janela quando o dono cita o cliente (atendimento mais antigo). */
export const INVOICEABLE_MAX_WINDOW_DAYS = 365;

export const isComboRow = (row: Pick<InvoiceableRow, "comboId" | "itemKinds">): boolean =>
  Boolean(row.comboId) || row.itemKinds.some((kind) => kind !== "SERVICE");

/**
 * Por que o bot não emite este atendimento (a emissão fica no painel):
 * combo exige revisão de tributação; fiado ainda não foi pago; pacote não
 * tem cobrança avulsa. Mesmas exclusões da emissão automática.
 */
export function blockReason(
  row: Pick<InvoiceableRow, "comboId" | "itemKinds" | "paymentMethod" | "clientPackageId">
): InvoiceBlockReason | null {
  if (isComboRow(row)) return "COMBO";
  if (row.clientPackageId) return "PACKAGE";
  if (row.paymentMethod === "fiado") return "FIADO";
  return null;
}

export const toCentsFromPrice = (price: number): number => Math.round(price * 100);

export function toOwnerBotInvoice(dto: InvoiceDto): OwnerBotInvoice {
  return {
    id: dto.id,
    number: dto.number ?? null,
    status: dto.status,
    customerName: dto.customerName,
    customerPhone: dto.customerPhone ?? null,
    hasCustomerEmail: Boolean(dto.customerEmail),
    totalCents: dto.totalCents,
    issuedAt: dto.issuedAt ?? null,
    createdAt: dto.createdAt,
    rejectionReason: dto.rejectionReason ?? null,
    pendingNotice: dto.pendingNotice ?? null,
    cancelPending: dto.cancelPending,
    cancelStage: (dto.cancelStage as OwnerBotInvoice["cancelStage"]) ?? null,
    appointmentId: dto.appointmentId ?? null,
    homologation: Boolean(dto.homologationNotice),
  };
}

function toInvoiceable(row: InvoiceableRow, invoiced: boolean): OwnerBotInvoiceable | null {
  if (row.status !== "COMPLETED" || !row.completedAt) return null;
  if (!row.finalPrice || row.finalPrice <= 0) return null;
  return {
    id: row.id,
    customerName: row.customerName,
    serviceName: row.itemNames.join("; ") || row.serviceName,
    valueCents: toCentsFromPrice(row.finalPrice),
    completedAt: row.completedAt,
    blocked: blockReason(row),
    invoiced,
  };
}

/**
 * Entrada de emissão do bot: consumidor final (sem CPF/CNPJ e sem e-mail),
 * um único item com o valor cobrado no atendimento. Combo não chega aqui.
 */
export function buildBotIssueInput(row: InvoiceableRow) {
  if (row.status !== "COMPLETED" || !row.completedAt || !row.finalPrice || row.finalPrice <= 0) {
    throw new AppError("Só atendimentos concluídos e cobrados podem virar nota.", 409);
  }
  if (blockReason(row)) {
    throw new AppError("Este atendimento deve ser emitido pelo painel de notas fiscais.", 409);
  }
  return issueInvoiceSchema.parse({
    appointmentId: row.id,
    customerName: row.customerName,
    customerDocument: null,
    customerEmail: null,
    competence: new Intl.DateTimeFormat("sv-SE", { timeZone: row.timezone }).format(
      row.completedAt
    ),
    items: [
      {
        serviceId: row.serviceId,
        description: (row.itemNames.join("; ") || row.serviceName).slice(0, 200),
        quantity: 1,
        unitAmountCents: toCentsFromPrice(row.finalPrice),
      },
    ],
  });
}

const prismaInvoiceDb: OwnerBotInvoiceDb = {
  async completedSince(barbershopId, since, limit) {
    const { prisma } = await import("@/libs/prismaClient");
    const rows = await prisma.appointment.findMany({
      where: {
        barbershopId,
        status: "COMPLETED",
        finalPrice: { gt: 0 },
        completedAt: { gte: since },
      },
      orderBy: { completedAt: "desc" },
      take: limit,
      select: ROW_SELECT(barbershopId),
    });
    return rows.map(mapRow);
  },
  async appointment(barbershopId, id) {
    const { prisma } = await import("@/libs/prismaClient");
    const row = await prisma.appointment.findFirst({
      where: { id, barbershopId },
      select: ROW_SELECT(barbershopId),
    });
    return row ? mapRow(row) : null;
  },
  async invoicedAppointmentIds(barbershopId, ids) {
    if (!ids.length) return new Set();
    const { prisma } = await import("@/libs/prismaClient");
    const found = await prisma.taxInvoice.findMany({
      where: { barbershopId, appointmentId: { in: ids }, status: { not: "CANCELED" } },
      select: { appointmentId: true },
    });
    return new Set(
      found.flatMap((r: { appointmentId: string | null }) =>
        r.appointmentId ? [r.appointmentId] : []
      )
    );
  },
};

function ROW_SELECT(barbershopId: string) {
  return {
    id: true,
    status: true,
    customerName: true,
    finalPrice: true,
    completedAt: true,
    serviceId: true,
    comboId: true,
    paymentMethod: true,
    clientPackageId: true,
    service: { select: { name: true } },
    barbershop: { select: { timezone: true } },
    items: { where: { barbershopId }, select: { name: true, kind: true } },
  } as const;
}

function mapRow(a: {
  id: string;
  status: string;
  customerName: string;
  finalPrice: number | null;
  completedAt: Date | null;
  serviceId: string;
  comboId: string | null;
  paymentMethod: string | null;
  clientPackageId: string | null;
  service: { name: string };
  barbershop: { timezone: string };
  items: Array<{ name: string; kind: string }>;
}): InvoiceableRow {
  return {
    id: a.id,
    status: a.status,
    customerName: a.customerName,
    finalPrice: a.finalPrice,
    completedAt: a.completedAt,
    serviceId: a.serviceId,
    serviceName: a.service.name,
    comboId: a.comboId,
    paymentMethod: a.paymentMethod,
    clientPackageId: a.clientPackageId,
    itemKinds: a.items.map((i) => i.kind),
    itemNames: a.items.map((i) => i.name),
    timezone: a.barbershop.timezone,
  };
}

export function createOwnerBotInvoiceActions(
  deps: { useCases?: UseCasesLike; db?: OwnerBotInvoiceDb } = {}
): OwnerBotInvoiceActions {
  let cached: UseCasesLike | undefined = deps.useCases;
  const useCases = (): UseCasesLike => (cached ??= new InvoiceUseCases());
  const db = deps.db ?? prismaInvoiceDb;

  return {
    async listInvoices(barbershopId, { statuses, limit }) {
      const base = { page: 1, pageSize: Math.min(Math.max(limit, 1), 100) } as const;
      const pages = await Promise.all(
        (statuses?.length ? statuses : [undefined]).map((status) =>
          useCases().list(barbershopId, { ...base, status })
        )
      );
      const items = pages
        .flatMap((page) => page.items)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .slice(0, limit)
        .map(toOwnerBotInvoice);
      return { items, summary: pages[0].summary };
    },

    async getInvoice(barbershopId, id) {
      return toOwnerBotInvoice(await useCases().get(barbershopId, id));
    },

    async listInvoiceable(barbershopId, limit, windowDays = INVOICEABLE_WINDOW_DAYS) {
      const days = Math.min(Math.max(Math.trunc(windowDays), 1), INVOICEABLE_MAX_WINDOW_DAYS);
      const since = new Date(Date.now() - days * 86_400_000);
      // Janela maior (busca por cliente): traz mais linhas, o filtro por nome é do comando.
      const depth = days > INVOICEABLE_WINDOW_DAYS ? 15 : 3;
      const rows = await db.completedSince(barbershopId, since, Math.max(limit, 1) * depth);
      const invoiced = await db.invoicedAppointmentIds(
        barbershopId,
        rows.map((r) => r.id)
      );
      return rows
        .map((row) => toInvoiceable(row, invoiced.has(row.id)))
        .filter((row): row is OwnerBotInvoiceable => row !== null);
    },

    async getFiscalReadiness(barbershopId) {
      const settings = await useCases().getSettings(barbershopId);
      if (!settings.enabled) return { ready: false, reason: "DISABLED" };
      if (settings.provider === "NOTAAS" && !settings.notaasKeyConfigured) {
        return { ready: false, reason: "MISSING_KEY" };
      }
      const expiresAt = settings.certificateExpiresAt
        ? new Date(settings.certificateExpiresAt)
        : null;
      if (settings.provider === "NOTAAS" && expiresAt && expiresAt.getTime() <= Date.now()) {
        return { ready: false, reason: "CERTIFICATE_EXPIRED" };
      }
      return { ready: true };
    },

    async getInvoiceable(barbershopId, appointmentId) {
      const row = await db.appointment(barbershopId, appointmentId);
      if (!row) return null;
      const invoiced = await db.invoicedAppointmentIds(barbershopId, [row.id]);
      return toInvoiceable(row, invoiced.has(row.id));
    },

    async issueInvoice(appointmentId, actor, idempotencyKey) {
      const row = await db.appointment(actor.barbershopId, appointmentId);
      if (!row) throw new AppError("Atendimento não encontrado.", 404);
      const input = buildBotIssueInput(row);
      const dto = await useCases().issue(actor.barbershopId, input, idempotencyKey);
      return toOwnerBotInvoice(dto as InvoiceDto);
    },

    async cancelInvoice(id, reason, actor) {
      return toOwnerBotInvoice(await useCases().cancel(actor.barbershopId, id, reason));
    },

    async reissueInvoice(id, actor) {
      return toOwnerBotInvoice(await useCases().reissue(actor.barbershopId, id));
    },

    async resendInvoice(id, channel, actor, to) {
      return useCases().resend(actor.barbershopId, id, channel, to);
    },
  };
}
