/**
 * Monta o pedido do motor de preço a partir do banco.
 *
 * É a ponte entre o motor **puro** (`pricingEngine.ts`) e o Prisma: carrega os
 * snapshots (serviços, combos, promoções) e calcula o custo da condição
 * "primeiro agendamento" e do limite por cliente.
 *
 * O mesmo carregamento serve ao preview público, à criação do agendamento
 * (painel e agenda pública) e à conclusão da fila — o preço é SEMPRE do
 * servidor.
 */

import { prisma, type AppTx } from '@/libs/prismaClient';
import type {
  ComboSnapshot,
  PricingChannel,
  PricingRequest,
  PricingRequestItem,
  PromotionScope,
  PromotionSnapshot,
  PromotionState,
  ServiceSnapshot,
} from './types';

type DbClient = AppTx;

export interface PricingContext {
  services: ServiceSnapshot[];
  combos: ComboSnapshot[];
  promotions: PromotionSnapshot[];
}

function toServiceSnapshot(row: {
  id: string;
  name: string;
  price: number;
  avgTimeMinutes: number;
  categoryId: string | null;
  active: boolean;
  publicBookable: boolean;
  commissionPercent: number;
}): ServiceSnapshot {
  return {
    id: row.id,
    name: row.name,
    price: row.price,
    avgTimeMinutes: row.avgTimeMinutes,
    categoryId: row.categoryId,
    active: row.active,
    publicBookable: row.publicBookable,
    commissionPercent: row.commissionPercent,
  };
}

function toComboSnapshot(row: {
  id: string;
  name: string;
  description: string | null;
  comboPrice: number;
  discountPercent: number | null;
  durationMinutes: number | null;
  validFrom: Date | null;
  validUntil: Date | null;
  eligibleProfessionalIds: string[];
  isActive: boolean;
  deletedAt: Date | null;
  items: Array<{ serviceId: string; variationId: string | null }>;
}): ComboSnapshot {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    comboPrice: row.comboPrice,
    discountPercent: row.discountPercent,
    durationMinutes: row.durationMinutes,
    validFrom: row.validFrom,
    validUntil: row.validUntil,
    eligibleProfessionalIds: row.eligibleProfessionalIds ?? [],
    active: row.isActive,
    deleted: row.deletedAt !== null,
    items: row.items.map((item) => ({ serviceId: item.serviceId, variationId: item.variationId })),
  };
}

/**
 * Carrega os snapshots do catálogo do salão.
 *
 * `at` filtra a validade dos combos; promoções são carregadas **todas** (o
 * motor decide o que se aplica) para que o preview explique os motivos de não
 * aplicação.
 */
export async function loadPricingContext(
  barbershopId: string,
  options: {
    at: Date;
    clientId?: string | null;
    db?: DbClient;
  }
): Promise<PricingContext> {
  const db = options.db ?? prisma;

  const [serviceRows, comboRows, promotionRows] = await Promise.all([
    db.service.findMany({
      where: { barbershopId },
      select: {
        id: true,
        name: true,
        price: true,
        avgTimeMinutes: true,
        categoryId: true,
        active: true,
        publicBookable: true,
        commissionPercent: true,
      },
      orderBy: { name: 'asc' },
    }),
    db.serviceCombo.findMany({
      where: { barbershopId, deletedAt: null },
      select: {
        id: true,
        name: true,
        description: true,
        comboPrice: true,
        discountPercent: true,
        durationMinutes: true,
        validFrom: true,
        validUntil: true,
        eligibleProfessionalIds: true,
        isActive: true,
        deletedAt: true,
        items: { select: { serviceId: true, variationId: true }, orderBy: { sortOrder: 'asc' } },
      },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    }),
    db.voucher.findMany({
      where: { barbershopId, deletedAt: null },
      select: {
        id: true,
        name: true,
        code: true,
        description: true,
        type: true,
        value: true,
        scope: true,
        targetIds: true,
        applicableServiceIds: true,
        stackable: true,
        state: true,
        isActive: true,
        weekdays: true,
        startMinutes: true,
        endMinutes: true,
        firstAppointmentOnly: true,
        professionalIds: true,
        channels: true,
        maxUses: true,
        usedCount: true,
        perClientLimit: true,
        startAt: true,
        endAt: true,
        deletedAt: true,
      },
      orderBy: { createdAt: 'desc' },
    }),
  ]);

  // Usos do cliente (limite por cliente) e total de agendamentos (primeiro agendamento).
  const clientId = options.clientId ?? null;
  const usageByPromotion = new Map<string, number>();
  let clientAppointmentCount = 0;
  if (clientId && promotionRows.length > 0) {
    const usages = await db.voucherUsage.groupBy({
      by: ['voucherId'],
      where: {
        voucherId: { in: promotionRows.map((row) => row.id) },
        clientId,
        cancelledAt: null,
      },
      _count: { _all: true },
    });
    for (const usage of usages) usageByPromotion.set(usage.voucherId, usage._count._all);

    clientAppointmentCount = await db.appointment.count({
      where: {
        barbershopId,
        clientId,
        status: { notIn: ['CANCELLED', 'NO_SHOW'] },
      },
    });
  }

  const promotions: PromotionSnapshot[] = promotionRows.map((row) =>
    toPromotionSnapshot(row, usageByPromotion.get(row.id) ?? 0, clientAppointmentCount)
  );

  return {
    services: serviceRows.map(toServiceSnapshot),
    combos: comboRows.map(toComboSnapshot),
    promotions,
  };
}

/** Converte a linha do banco no snapshot de promoção usado pelo motor. */
export function toPromotionSnapshot(
  row: {
    id: string;
    name: string | null;
    description: string | null;
    code: string | null;
    type: string;
    value: unknown;
    scope: string | null;
    targetIds: string[];
    applicableServiceIds: unknown;
    stackable: boolean;
    state: string | null;
    isActive: boolean;
    weekdays: number[];
    startMinutes: number | null;
    endMinutes: number | null;
    firstAppointmentOnly: boolean;
    professionalIds: string[];
    channels: string[];
    maxUses: number | null;
    usedCount: number;
    perClientLimit: number;
    startAt: Date;
    endAt: Date;
    deletedAt: Date | null;
  },
  clientUsageCount: number,
  clientAppointmentCount: number
): PromotionSnapshot {
  const legacyTargets = Array.isArray(row.applicableServiceIds)
    ? (row.applicableServiceIds as string[])
    : [];
  const targets = row.targetIds && row.targetIds.length > 0 ? row.targetIds : legacyTargets;
  return {
    id: row.id,
    name: row.name ?? row.description,
    code: row.code,
    type: row.type === 'PERCENT' || row.type === 'FIXED' ? row.type : 'PERCENT',
    value: Number(row.value),
    scope: (row.scope as PromotionScope | null) ?? 'SERVICES',
    targetIds: targets,
    stackable: row.stackable,
    state: row.state as PromotionState | null,
    isActive: row.isActive,
    weekdays: row.weekdays ?? [],
    startMinutes: row.startMinutes,
    endMinutes: row.endMinutes,
    firstAppointmentOnly: row.firstAppointmentOnly,
    professionalIds: row.professionalIds ?? [],
    channels: (row.channels ?? []) as PricingChannel[],
    maxUses: row.maxUses,
    usedCount: row.usedCount,
    perClientLimit: row.perClientLimit,
    startAt: row.startAt,
    endAt: row.endAt,
    clientUsageCount,
    clientAppointmentCount,
    deleted: row.deletedAt !== null,
  };
}

/**
 * Recarrega **apenas** as promoções indicadas, com os contadores de uso
 * atualizados (usos do cliente + agendamentos do cliente).
 *
 * Usado depois do `SELECT … FOR UPDATE` nas linhas de `vouchers`: o motor roda
 * de novo com os números frescos e o resultado é o que vale.
 */
export async function loadPromotionSnapshots(
  db: DbClient,
  barbershopId: string,
  ids: string[],
  clientId?: string | null
): Promise<PromotionSnapshot[]> {
  if (ids.length === 0) return [];

  const rows = await db.voucher.findMany({
    where: { id: { in: ids }, barbershopId },
    select: {
      id: true,
      name: true,
      description: true,
      code: true,
      type: true,
      value: true,
      scope: true,
      targetIds: true,
      applicableServiceIds: true,
      stackable: true,
      state: true,
      isActive: true,
      weekdays: true,
      startMinutes: true,
      endMinutes: true,
      firstAppointmentOnly: true,
      professionalIds: true,
      channels: true,
      maxUses: true,
      usedCount: true,
      perClientLimit: true,
      startAt: true,
      endAt: true,
      deletedAt: true,
    },
  });

  const usageByPromotion = new Map<string, number>();
  let clientAppointmentCount = 0;
  const targetClientId = clientId ?? null;
  if (targetClientId) {
    const usages = await db.voucherUsage.groupBy({
      by: ['voucherId'],
      where: {
        voucherId: { in: rows.map((row) => row.id) },
        clientId: targetClientId,
        cancelledAt: null,
      },
      _count: { _all: true },
    });
    for (const usage of usages) usageByPromotion.set(usage.voucherId, usage._count._all);

    clientAppointmentCount = await db.appointment.count({
      where: {
        barbershopId,
        clientId: targetClientId,
        status: { notIn: ['CANCELLED', 'NO_SHOW'] },
      },
    });
  }

  return rows.map((row) =>
    toPromotionSnapshot(row, usageByPromotion.get(row.id) ?? 0, clientAppointmentCount)
  );
}

/** Monta o pedido do motor a partir do contexto carregado. */
export function buildPricingRequest(
  context: PricingContext,
  input: {
    items: PricingRequestItem[];
    at: Date;
    channel: PricingChannel;
    couponCode?: string | null;
    staffId?: string | null;
    clientId?: string | null;
  }
): PricingRequest {
  return {
    items: input.items,
    at: input.at,
    channel: input.channel,
    couponCode: input.couponCode ?? null,
    staffId: input.staffId ?? null,
    clientId: input.clientId ?? null,
    services: context.services,
    combos: context.combos,
    promotions: context.promotions,
  };
}

/**
 * Instante do atendimento a partir de `date` (YYYY-MM-DD) + `time` (HH:MM),
 * no fuso do salão (America/Sao_Paulo).
 *
 * O agendamento do repo guarda **data civil + hora** (sem timestamp), então a
 * conversão acontece aqui — sempre no fuso do salão.
 */
export function appointmentInstant(date: string, time: string, timezone = 'America/Sao_Paulo'): Date {
  const [year, month, day] = date.slice(0, 10).split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  // Contrói o instante local do salão e converte para UTC usando o mesmo
  // truque do calendário: monta a data civil como UTC e subtrai o offset.
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  const offset = timezoneOffsetMs(new Date(guess), timezone);
  return new Date(guess - offset);
}

/** Offset (ms) da zona em relação a UTC no instante informado. */
function timezoneOffsetMs(date: Date, timezone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const get = (type: string): number => Number(parts.find((p) => p.type === type)?.value ?? '0');
  const hour = get('hour') === 24 ? 0 : get('hour');
  const asUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    hour,
    get('minute'),
    get('second')
  );
  return asUtc - date.getTime();
}
