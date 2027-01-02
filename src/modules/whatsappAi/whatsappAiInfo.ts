import { queueAreaKey, queueAreaWhere } from "@/modules/queue/utils/queueArea";
import { prisma } from "@/libs/prismaClient";
import { ProductType } from "@prisma/client";
import { supportsQueue } from "@/shared/utils/operationMode";
import { salonClientWhatsappKey } from "@/modules/clients/utils/ensureSalonClient";
import { derivePromotionStatus } from "@/modules/promotions/promotionRepository";
import { computeAvailableQuantity } from "@/modules/productReservations/reservationRules";
import { getShopToday } from "@/modules/products/utils/productExpiration";
import { aiPhoneCandidates } from "./whatsappAiPhone";

/**
 * Consultas do atendente de IA sobre o CLIENTE e sobre o salão: nota fiscal,
 * Pix, promoções, fila, fidelidade e produtos.
 *
 * Regras de segurança:
 * - toda consulta é filtrada por `barbershopId` (multi-tenant);
 * - dados do cliente (nota, sinal, fila, pontos) só são buscados pelo
 *   telefone da própria conversa — nunca por um dado digitado na mensagem;
 * - nada interno sai daqui (custo, comissão, caso/processo, CPF/CNPJ).
 */

export type AiUpcomingAppointment = {
  date: string; // YYYY-MM-DD
  time: string; // HH:mm
  serviceName: string | null;
};

export type AiInvoiceInfo = {
  number: string | null;
  pdfUrl: string;
  issuedAt: Date | null;
  value: number;
};

export type AiPixInfo = {
  pixKey: string | null;
  instructions: string | null;
  pendingDeposits: Array<{
    amount: number;
    expiresAt: Date;
    appointmentDate: string;
    appointmentTime: string;
    serviceName: string | null;
  }>;
};

export type AiPromotionInfo = {
  name: string;
  description: string | null;
  code: string | null;
  type: "PERCENT" | "FIXED" | "FREE_SERVICE" | "BUY_X_GET_Y";
  value: number;
  allServices: boolean;
  serviceNames: string[];
  weekdays: number[];
  startMinutes: number | null;
  endMinutes: number | null;
  firstAppointmentOnly: boolean;
  minPurchase: number | null;
  endAt: Date;
};

export type AiComboInfo = {
  name: string;
  /** Preço fixo do combo; null quando o combo é definido por percentual. */
  price: number | null;
};

export type AiOffersInfo = { promotions: AiPromotionInfo[]; combos: AiComboInfo[] };

export type AiQueueInfo = {
  /** Salão sem fila (só horário marcado). */
  enabled: boolean;
  waitingCount: number;
  /** Só para quem está fora da fila e quando há mais de uma modalidade esperando. */
  waitingByArea?: { area: string; count: number }[];
  mine: {
    status: "WAITING" | "IN_CHAIR";
    /** 1 = próximo. Null quando já está na cadeira. */
    position: number | null;
    estimatedStartAt: Date | null;
    serviceName: string | null;
  } | null;
};

export type AiLoyaltyInfo = {
  programActive: boolean;
  /** O telefone não está no CRM do salão. */
  clientFound: boolean;
  visitsRequired: number;
  rewardDescription: string;
  totalVisits: number;
  rewardsAvailable: number;
  visitsToNextReward: number;
  cashbackEnabled: boolean;
  cashbackBalance: number;
};

export type AiProductInfo = {
  name: string;
  description: string | null;
  price: number;
  /** Null = estoque não controlado (sempre disponível). */
  available: number | null;
  unitLabel: string;
};

export interface InfoGateway {
  upcomingAppointments(
    barbershopId: string,
    phone: string,
    timezone: string
  ): Promise<AiUpcomingAppointment[]>;
  invoices(barbershopId: string, phone: string): Promise<AiInvoiceInfo[]>;
  pix(barbershopId: string, phone: string, now: Date): Promise<AiPixInfo>;
  offers(barbershopId: string, now: Date): Promise<AiOffersInfo>;
  queue(barbershopId: string, phone: string): Promise<AiQueueInfo>;
  loyalty(barbershopId: string, phone: string): Promise<AiLoyaltyInfo>;
  products(barbershopId: string, now: Date, timezone: string): Promise<AiProductInfo[]>;
}

const MAX_INVOICES = 3;
const MAX_PROMOTIONS = 5;
const MAX_COMBOS = 3;
const MAX_PRODUCTS = 100;

/** Telefones no formato gravado em agendamentos/fila (com e sem DDI). */
function phoneVariants(phone: string): string[] {
  return aiPhoneCandidates(phone);
}

function dateOnly(value: Date): string {
  return value.toISOString().slice(0, 10);
}

export const prismaInfoGateway: InfoGateway = {
  async upcomingAppointments(barbershopId, phone, timezone) {
    const variants = phoneVariants(phone);
    if (variants.length === 0) return [];
    const today = getShopToday(timezone);
    const rows = await prisma.appointment.findMany({
      where: {
        barbershopId,
        whatsapp: { in: variants },
        status: { in: ["CONFIRMED", "CHECKED_IN"] },
        date: { gte: new Date(`${today}T00:00:00.000Z`) },
      },
      select: { date: true, time: true, service: { select: { name: true } } },
      orderBy: [{ date: "asc" }, { time: "asc" }],
      take: 3,
    });
    return rows.map((row) => ({
      date: dateOnly(row.date),
      time: row.time,
      serviceName: row.service?.name ?? null,
    }));
  },

  async invoices(barbershopId, phone) {
    const variants = phoneVariants(phone);
    if (variants.length === 0) return [];
    // A nota é do cliente da conversa: o agendamento que a originou tem o mesmo
    // WhatsApp e o mesmo salão (TaxInvoice só guarda o id do agendamento).
    const appointments = await prisma.appointment.findMany({
      where: { barbershopId, whatsapp: { in: variants } },
      select: { id: true },
      orderBy: { date: "desc" },
      take: 200,
    });
    if (appointments.length === 0) return [];
    const invoices = await prisma.taxInvoice.findMany({
      where: {
        barbershopId,
        status: "AUTHORIZED",
        pdfUrl: { not: null },
        appointmentId: { in: appointments.map((appointment) => appointment.id) },
      },
      select: { number: true, pdfUrl: true, issuedAt: true, serviceValue: true },
      orderBy: { issuedAt: "desc" },
      take: MAX_INVOICES,
    });
    return invoices
      .filter((invoice): invoice is typeof invoice & { pdfUrl: string } => Boolean(invoice.pdfUrl))
      .map((invoice) => ({
        number: invoice.number,
        pdfUrl: invoice.pdfUrl,
        issuedAt: invoice.issuedAt,
        value: Number(invoice.serviceValue),
      }));
  },

  async pix(barbershopId, phone, now) {
    const variants = phoneVariants(phone);
    const [policy, deposits] = await Promise.all([
      prisma.appointmentPolicy.findUnique({
        where: { barbershopId },
        select: { depositPixKey: true, depositInstructions: true },
      }),
      variants.length === 0
        ? Promise.resolve([])
        : prisma.appointmentDeposit.findMany({
            where: {
              barbershopId,
              status: "PENDING",
              expiresAt: { gt: now },
              appointment: {
                whatsapp: { in: variants },
                status: { in: ["CONFIRMED", "CHECKED_IN"] },
              },
            },
            select: {
              expectedAmount: true,
              expiresAt: true,
              appointment: {
                select: { date: true, time: true, service: { select: { name: true } } },
              },
            },
            orderBy: { expiresAt: "asc" },
            take: 3,
          }),
    ]);

    return {
      pixKey: policy?.depositPixKey?.trim() || null,
      instructions: policy?.depositInstructions?.trim() || null,
      pendingDeposits: deposits.map((deposit) => ({
        amount: Number(deposit.expectedAmount),
        expiresAt: deposit.expiresAt,
        appointmentDate: dateOnly(deposit.appointment.date),
        appointmentTime: deposit.appointment.time,
        serviceName: deposit.appointment.service?.name ?? null,
      })),
    };
  },

  async offers(barbershopId, now) {
    const [vouchers, combos] = await Promise.all([
      prisma.voucher.findMany({
        where: { barbershopId, deletedAt: null, startAt: { lte: now }, endAt: { gte: now } },
        select: {
          name: true,
          description: true,
          code: true,
          type: true,
          value: true,
          scope: true,
          targetIds: true,
          applicableServiceIds: true,
          state: true,
          isActive: true,
          weekdays: true,
          startMinutes: true,
          endMinutes: true,
          firstAppointmentOnly: true,
          channels: true,
          minPurchase: true,
          maxUses: true,
          usedCount: true,
          startAt: true,
          endAt: true,
        },
        orderBy: { endAt: "asc" },
        take: 30,
      }),
      prisma.serviceCombo.findMany({
        where: {
          barbershopId,
          isActive: true,
          deletedAt: null,
          AND: [
            { OR: [{ validFrom: null }, { validFrom: { lte: now } }] },
            { OR: [{ validUntil: null }, { validUntil: { gte: now } }] },
          ],
        },
        select: { name: true, comboPrice: true, discountPercent: true },
        orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
        take: MAX_COMBOS,
      }),
    ]);

    // Só o que o cliente pode ver: ativa de fato (não rascunho/pausada/esgotada)
    // e vale na agenda pública (canais vazios = todos).
    const visible = vouchers
      .filter(
        (voucher) =>
          derivePromotionStatus(
            {
              state: voucher.state,
              isActive: voucher.isActive,
              startAt: voucher.startAt,
              endAt: voucher.endAt,
              maxUses: voucher.maxUses,
              usedCount: voucher.usedCount,
            },
            now
          ) === "ACTIVE"
      )
      .filter((voucher) => voucher.channels.length === 0 || voucher.channels.includes("PUBLIC"))
      .slice(0, MAX_PROMOTIONS);

    const serviceIds = new Set<string>();
    for (const voucher of visible) {
      if ((voucher.scope ?? "SERVICES") !== "SERVICES") continue;
      const legacy = Array.isArray(voucher.applicableServiceIds)
        ? (voucher.applicableServiceIds as string[])
        : [];
      for (const id of voucher.targetIds.length > 0 ? voucher.targetIds : legacy)
        serviceIds.add(id);
    }
    const services = serviceIds.size
      ? await prisma.service.findMany({
          where: { barbershopId, id: { in: [...serviceIds] } },
          select: { id: true, name: true },
        })
      : [];
    const serviceName = new Map(services.map((service) => [service.id, service.name]));

    const promotions = visible.map<AiPromotionInfo>((voucher) => {
      const scope = voucher.scope ?? "SERVICES";
      const legacy = Array.isArray(voucher.applicableServiceIds)
        ? (voucher.applicableServiceIds as string[])
        : [];
      const targets = voucher.targetIds.length > 0 ? voucher.targetIds : legacy;
      return {
        name: voucher.name ?? voucher.description ?? voucher.code ?? "Promoção",
        description: voucher.name ? voucher.description : null,
        code: voucher.code,
        type: voucher.type,
        value: Number(voucher.value),
        allServices: scope === "ALL" || (scope === "SERVICES" && targets.length === 0),
        serviceNames:
          scope === "SERVICES"
            ? targets
                .map((id) => serviceName.get(id))
                .filter((name): name is string => Boolean(name))
            : [],
        weekdays: voucher.weekdays,
        startMinutes: voucher.startMinutes,
        endMinutes: voucher.endMinutes,
        firstAppointmentOnly: voucher.firstAppointmentOnly,
        minPurchase: voucher.minPurchase === null ? null : Number(voucher.minPurchase),
        endAt: voucher.endAt,
      };
    });

    return {
      promotions,
      combos: combos.map((combo) => ({
        name: combo.name,
        price: combo.discountPercent === null ? Number(combo.comboPrice) : null,
      })),
    };
  },

  async queue(barbershopId, phone) {
    const shop = await prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: { operationMode: true, businessSegment: true },
    });
    if (!shop || !supportsQueue(shop.operationMode as never)) {
      return { enabled: false, waitingCount: 0, mine: null };
    }

    const variants = phoneVariants(phone);
    const [waitingCount, own] = await Promise.all([
      prisma.queueItem.count({ where: { barbershopId, status: "WAITING", archivedAt: null } }),
      variants.length === 0
        ? Promise.resolve(null)
        : prisma.queueItem.findFirst({
            where: {
              barbershopId,
              whatsapp: { in: variants },
              status: { in: ["WAITING", "IN_CHAIR"] },
              archivedAt: null,
            },
            select: {
              id: true,
              status: true,
              joinedAt: true,
              estimatedStartAt: true,
              service: { select: { name: true, area: true } },
            },
            orderBy: [{ joinedAt: "asc" }, { id: "asc" }],
          }),
    ]);

    if (!own) {
      const counts = new Map<string, number>();
      if (waitingCount > 0) {
        const rows = await prisma.queueItem.findMany({
          where: { barbershopId, status: "WAITING", archivedAt: null },
          select: { service: { select: { area: true } } },
        });
        for (const row of rows) {
          const key = queueAreaKey(row.service?.area, shop.businessSegment);
          counts.set(key, (counts.get(key) ?? 0) + 1);
        }
      }
      const waitingByArea = ["HAIR", "NAILS", "LASH", "OTHER"]
        .filter((area) => counts.has(area))
        .map((area) => ({ area, count: counts.get(area)! }));
      return {
        enabled: true,
        waitingCount,
        ...(waitingByArea.length > 1 && { waitingByArea }),
        mine: null,
      };
    }

    let position: number | null = null;
    if (own.status === "WAITING") {
      // Mesma ordem da fila do salão (chegada, depois id), só na modalidade dela.
      const ahead = await prisma.queueItem.count({
        where: {
          barbershopId,
          status: "WAITING",
          archivedAt: null,
          OR: [{ joinedAt: { lt: own.joinedAt } }, { joinedAt: own.joinedAt, id: { lt: own.id } }],
          AND: [{ service: queueAreaWhere(own.service?.area, shop.businessSegment) }],
        },
      });
      position = ahead + 1;
    }

    return {
      enabled: true,
      waitingCount,
      mine: {
        status: own.status as "WAITING" | "IN_CHAIR",
        position,
        estimatedStartAt: own.estimatedStartAt,
        serviceName: own.service?.name ?? null,
      },
    };
  },

  async loyalty(barbershopId, phone) {
    const program = await prisma.loyaltyProgram.findUnique({ where: { barbershopId } });
    const config = (program?.config ?? {}) as {
      visitsRequired?: number;
      rewardDescription?: string;
      cashbackEnabled?: boolean;
    };
    const visitsRequired = Math.max(1, Number(config.visitsRequired ?? 10));
    const base: AiLoyaltyInfo = {
      programActive: Boolean(program?.isActive),
      clientFound: false,
      visitsRequired,
      rewardDescription: config.rewardDescription?.trim() || "uma recompensa",
      totalVisits: 0,
      rewardsAvailable: 0,
      visitsToNextReward: visitsRequired,
      cashbackEnabled: Boolean(config.cashbackEnabled),
      cashbackBalance: 0,
    };
    if (!program?.isActive) return base;

    const key = salonClientWhatsappKey(phone);
    if (!key) return base;
    const client = await prisma.salonClient.findFirst({
      where: { barbershopId, normalizedWhatsapp: key },
      select: { id: true },
    });
    if (!client) return base;

    const account = await prisma.loyaltyAccount.findUnique({
      where: { barbershopId_clientId: { barbershopId, clientId: client.id } },
      select: { id: true, totalVisits: true, rewardCount: true },
    });
    if (!account) return { ...base, clientFound: true };

    let cashbackBalance = 0;
    if (config.cashbackEnabled) {
      const entries = await prisma.loyaltyLedgerEntry.findMany({
        where: { accountId: account.id, type: { in: ["CASHBACK_EARNED", "CASHBACK_REDEEMED"] } },
        select: { type: true, metadata: true },
        take: 5000,
      });
      for (const entry of entries) {
        const amount = Number((entry.metadata as { amount?: number } | null)?.amount ?? 0);
        cashbackBalance += entry.type === "CASHBACK_EARNED" ? amount : -amount;
      }
    }

    const earned = Math.floor(account.totalVisits / visitsRequired);
    return {
      ...base,
      clientFound: true,
      totalVisits: account.totalVisits,
      rewardsAvailable: Math.max(0, earned - account.rewardCount),
      visitsToNextReward: visitsRequired - (account.totalVisits % visitsRequired),
      cashbackBalance: Math.max(0, Math.round(cashbackBalance * 100) / 100),
    };
  },

  async products(barbershopId, now, timezone) {
    const today = getShopToday(timezone);
    const rows = await prisma.product.findMany({
      where: {
        barbershopId,
        active: true,
        type: { in: [ProductType.RETAIL, ProductType.BOTH] },
        OR: [
          { expirationDate: null },
          { expirationDate: { gte: new Date(`${today}T00:00:00.000Z`) } },
        ],
      },
      select: {
        id: true,
        name: true,
        description: true,
        salePrice: true,
        stockQty: true,
        trackStock: true,
        unitLabel: true,
      },
      orderBy: { name: "asc" },
      take: MAX_PRODUCTS,
    });
    if (rows.length === 0) return [];

    const reservedRows = await prisma.productReservation.groupBy({
      by: ["productId"],
      where: {
        barbershopId,
        productId: { in: rows.map((row) => row.id) },
        status: "RESERVED",
        expiresAt: { gt: now },
      },
      _sum: { quantity: true },
    });
    const reserved = new Map(
      reservedRows.map((row) => [row.productId, Number(row._sum.quantity ?? 0)])
    );

    return rows.map((row) => ({
      name: row.name,
      description: row.description,
      price: Number(row.salePrice),
      available: computeAvailableQuantity(row.stockQty, row.trackStock, reserved.get(row.id) ?? 0),
      unitLabel: row.unitLabel,
    }));
  },
};
