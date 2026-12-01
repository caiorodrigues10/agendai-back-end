/**
 * Integração do motor de preço com o agendamento.
 *
 * Regras que valem aqui (e em todo o fluxo de preço):
 *  · o **preço é sempre do servidor** — o cliente envia só ids;
 *  · o consumo de uma promoção é **atômico**: lock de linha (`FOR UPDATE`) +
 *    recontagem + `updateMany` com guarda de limite;
 *  · o agendamento guarda um **snapshot imutável** (preço de tabela,
 *    desconto, ids/nome/regra da promoção e do combo);
 *  · `soma das linhas == total` — as linhas gravadas em `appointment_items`
 *    reproduzem exatamente o cálculo.
 */

import type { AppTx } from '@/libs/prismaClient';
import { AppError } from '@/shared/errors/AppError';
import { priceCart } from './pricingEngine';
import {
  appointmentInstant,
  buildPricingRequest,
  loadPricingContext,
  loadPromotionSnapshots,
} from './pricingService';
import type {
  ComboSnapshot,
  PricingChannel,
  PricingResult,
  PromotionRejectionCode,
  PromotionSnapshot,
} from './types';

/** Entrada da precificação de um agendamento. */
export interface AppointmentPricingInput {
  barbershopId: string;
  /** Serviço avulso (obrigatório quando não há `comboId`). */
  serviceId?: string | null;
  /** Combo reservado (opcional). */
  comboId?: string | null;
  /** Cupom informado pelo cliente (case-insensitive). */
  couponCode?: string | null;
  /** Data civil do atendimento (YYYY-MM-DD). */
  date: string;
  /** Horário do atendimento (HH:MM). */
  time: string;
  /** Instante pronto (usado na fila, onde o atendimento é "agora"). */
  at?: Date;
  staffId?: string | null;
  clientId?: string | null;
  /** Canal de venda (público ou painel). */
  channel: PricingChannel;
}

/** Resultado da precificação de um agendamento. */
export interface AppointmentPricing {
  result: PricingResult;
  /** Combo reservado (null = serviço avulso). */
  combo: ComboSnapshot | null;
  /** Serviço principal gravado em `appointments.serviceId`. */
  primaryServiceId: string;
  /** Nome do serviço principal (snapshot). */
  primaryServiceName: string;
  /** Duração total em minutos (soma dos componentes no combo). */
  durationMinutes: number;
  /** Instante do atendimento (fuso America/Sao_Paulo). */
  at: Date;
}

/** Erro do motor → AppError de negócio (400). */
function throwPricingError(result: PricingResult): never {
  const first = result.errors[0];
  throw new AppError(first?.message ?? 'Não foi possível calcular o preço', 400, undefined, first?.code);
}

/**
 * Como cada motivo de recusa vira erro HTTP.
 *
 * Limite de uso (esgotada / limite por cliente) é **conflito** — o estado
 * mudou e o cliente precisa cotar de novo (409). As demais condições são
 * recusa do próprio pedido (400).
 */
const COUPON_REJECTION_ERRORS: Partial<
  Record<PromotionRejectionCode, { status: number; code: string }>
> = {
  EXHAUSTED: { status: 409, code: 'PROMOTION_LIMIT_REACHED' },
  CLIENT_LIMIT: { status: 409, code: 'PROMOTION_CLIENT_LIMIT_REACHED' },
  EXPIRED: { status: 400, code: 'PROMOTION_EXPIRED' },
  NOT_STARTED: { status: 400, code: 'PROMOTION_NOT_STARTED' },
  DRAFT: { status: 400, code: 'PROMOTION_UNAVAILABLE' },
  PAUSED: { status: 400, code: 'PROMOTION_UNAVAILABLE' },
  DELETED: { status: 400, code: 'PROMOTION_UNAVAILABLE' },
  CODE_MISMATCH: { status: 400, code: 'PROMOTION_CODE_MISMATCH' },
  REQUIRES_CODE: { status: 400, code: 'PROMOTION_CODE_MISMATCH' },
  WEEKDAY: { status: 400, code: 'PROMOTION_NOT_APPLICABLE' },
  TIME_WINDOW: { status: 400, code: 'PROMOTION_NOT_APPLICABLE' },
  CHANNEL: { status: 400, code: 'PROMOTION_NOT_APPLICABLE' },
  PROFESSIONAL: { status: 400, code: 'PROMOTION_NOT_APPLICABLE' },
  FIRST_APPOINTMENT_ONLY: { status: 400, code: 'PROMOTION_NOT_APPLICABLE' },
  TARGET: { status: 400, code: 'PROMOTION_NOT_APPLICABLE' },
  NOT_APPLICABLE_TO_COMBO: { status: 400, code: 'PROMOTION_NOT_APPLICABLE' },
  NO_DISCOUNT: { status: 400, code: 'PROMOTION_NOT_APPLICABLE' },
  NOT_BEST: { status: 400, code: 'PROMOTION_NOT_APPLICABLE' },
  NO_BALANCE: { status: 400, code: 'PROMOTION_NOT_APPLICABLE' },
};

/**
 * O cupom informado pelo cliente **não pode ser descartado em silêncio**.
 *
 * Se o cliente digitou um cupom e a promoção correspondente não entrou no
 * cálculo — porque esgotou, expirou, não vale para este carrinho, não vale
 * neste canal — o agendamento é **recusado** com um erro claro.
 *
 * Sem esta checagem, uma corrida entre duas reservas com o mesmo cupom
 * limitava a segunda a ser cobrava a **preço de tabela**, sem aviso nenhum:
 * o cliente viu o desconto na cotação e pagaria o valor cheio.
 *
 * (A cotação — `POST /offers/quote` — não usa esta regra: ela devolve o
 * resultado com o motivo da recusa, para a UI avisar antes de reservar.)
 */
function assertCouponHonored(
  result: PricingResult,
  couponCode: string | null | undefined,
  promotions: PromotionSnapshot[]
): void {
  const code = (couponCode ?? '').trim().toUpperCase();
  if (!code) return;

  const applied = result.appliedPromotions.some(
    (promo) => (promo.promotionCode ?? '').trim().toUpperCase() === code
  );
  if (applied) return;

  const promotion = promotions.find(
    (promo) => (promo.code ?? '').trim().toUpperCase() === code
  );
  if (!promotion) {
    throw new AppError('Cupom não encontrado', 400, undefined, 'PROMOTION_CODE_NOT_FOUND');
  }

  const rejection = result.rejectedPromotions.find(
    (item) => item.promotionId === promotion.id
  );
  const reasonCode = rejection?.reasonCode ?? 'TARGET';
  const mapped = COUPON_REJECTION_ERRORS[reasonCode] ?? {
    status: 400,
    code: 'PROMOTION_NOT_APPLICABLE',
  };
  throw new AppError(
    rejection?.reason ??
      `A promoção "${promotion.name ?? code}" não pode ser usada neste agendamento`,
    mapped.status,
    undefined,
    mapped.code
  );
}

/**
 * Calcula o preço do agendamento **dentro da transação**.
 *
 * Duas passagens:
 *  1. primeira leitura (sem lock) — define as promoções candidatas;
 *  2. lock de linha (`FOR UPDATE`) nas candidatas + nova leitura com os
 *     contadores frescos — o motor roda de novo e o resultado é o definitivo.
 *
 * Se a segunda passagem perder uma promoção (esgotou entre as duas), a
 * reserva é recusada com 409 — o cliente precisa cotar de novo.
 */
export async function priceAppointment(
  tx: AppTx,
  input: AppointmentPricingInput
): Promise<AppointmentPricing> {
  const at = input.at ?? appointmentInstant(input.date, input.time);
  const comboId = input.comboId ?? null;
  const serviceId = input.serviceId ?? null;

  if (!comboId && !serviceId) {
    throw new AppError('Escolha um serviço ou um combo', 400, undefined, 'EMPTY_CART');
  }

  const items = comboId
    ? [{ kind: 'COMBO' as const, refId: comboId, quantity: 1 }]
    : [{ kind: 'SERVICE' as const, refId: serviceId as string, quantity: 1 }];

  const context = await loadPricingContext(input.barbershopId, {
    at,
    clientId: input.clientId ?? null,
    db: tx,
  });

  const request = buildPricingRequest(context, {
    items,
    at,
    channel: input.channel,
    couponCode: input.couponCode ?? null,
    staffId: input.staffId ?? null,
    clientId: input.clientId ?? null,
  });

  const firstPass = priceCart(request);
  if (firstPass.errors.length > 0) throwPricingError(firstPass);

  // ─── 2ª passagem: lock + contadores frescos ───────────────────────────────
  const candidateIds = firstPass.appliedPromotions.map((promo) => promo.promotionId);
  let finalResult = firstPass;
  let finalPromotions = context.promotions;
  if (candidateIds.length > 0) {
    await tx.$queryRaw`
      SELECT id FROM vouchers
       WHERE id = ANY(${candidateIds}::uuid[])
         AND "barbershopId" = ${input.barbershopId}::uuid
       FOR UPDATE
    `;

    const fresh = await loadPromotionSnapshots(
      tx,
      input.barbershopId,
      candidateIds,
      input.clientId ?? null
    );
    const merged = mergePromotions(context.promotions, fresh);
    finalPromotions = merged;
    finalResult = priceCart(
      buildPricingRequest({ ...context, promotions: merged }, {
        items,
        at,
        channel: input.channel,
        couponCode: input.couponCode ?? null,
        staffId: input.staffId ?? null,
        clientId: input.clientId ?? null,
      })
    );
    if (finalResult.errors.length > 0) throwPricingError(finalResult);

    const lost = firstPass.appliedPromotions.find(
      (promo) => !finalResult.appliedPromotions.some((item) => item.promotionId === promo.promotionId)
    );
    if (lost) {
      throw new AppError(
        `A promoção "${lost.promotionName ?? lost.promotionCode ?? lost.promotionId}" atingiu o limite de uso. Atualize a cotação.`,
        409,
        undefined,
        'PROMOTION_LIMIT_REACHED'
      );
    }
  }

  // Cupom explícito que não entrou no cálculo → recusa clara (nunca cobrar
  // preço de tabela em silêncio depois de cotar com desconto).
  assertCouponHonored(finalResult, input.couponCode, finalPromotions);

  const line = finalResult.lines[0];
  if (!line) throw new AppError('Não foi possível calcular o preço', 400);

  const combo = comboId
    ? context.combos.find((item) => item.id === comboId) ?? null
    : null;

  const primaryServiceId = combo
    ? combo.items[0]?.serviceId
    : (line.refId as string);
  if (!primaryServiceId) {
    throw new AppError('Combo sem serviços', 400, undefined, 'COMBO_INVALID');
  }
  const primaryService = context.services.find((service) => service.id === primaryServiceId);

  return {
    result: finalResult,
    combo,
    primaryServiceId,
    primaryServiceName: primaryService?.name ?? line.name,
    durationMinutes: finalResult.durationMinutes,
    at,
  };
}

/** Substitui as promoções recarregadas (frescas) no contexto original. */
function mergePromotions(
  original: PromotionSnapshot[],
  fresh: PromotionSnapshot[]
): PromotionSnapshot[] {
  if (fresh.length === 0) return original;
  const byId = new Map(fresh.map((promo) => [promo.id, promo]));
  return original.map((promo) => byId.get(promo.id) ?? promo);
}

/** Linha gravada em `appointment_items`. */
export interface AppointmentItemRow {
  kind: 'SERVICE' | 'COMBO' | 'COMPONENT';
  serviceId: string | null;
  comboId: string | null;
  name: string;
  unitListPrice: number;
  quantity: number;
  listPrice: number;
  discountAmount: number;
  finalPrice: number;
  durationMinutes: number;
  promotionId: string | null;
  promotionName: string | null;
  promotionCode: string | null;
  promotionRule: unknown | null;
  commissionPercent: number | null;
  commissionAmount: number | null;
  sortOrder: number;
}

/**
 * Traduz o resultado do motor nas linhas de `appointment_items`.
 *
 * · serviço avulso → 1 linha `SERVICE`;
 * · combo → 1 linha `COMBO` + 1 linha `COMPONENT` por serviço (rateio da
 *   comissão e do desconto por serviço).
 *
 * A soma das linhas de **primeiro nível** (`SERVICE`/`COMBO`) é exatamente o
 * total do agendamento; as linhas `COMPONENT` são o detalhamento do combo.
 */
export function buildAppointmentItems(
  pricing: AppointmentPricing,
  appointmentId: string,
  barbershopId: string
): Array<Omit<AppointmentItemRow, 'kind' | 'serviceId' | 'comboId'> & {
  kind: AppointmentItemRow['kind'];
  serviceId: string | null;
  comboId: string | null;
}> {
  const rows: AppointmentItemRow[] = [];

  pricing.result.lines.forEach((line, index) => {
    const offer = line.appliedOffers[0] ?? null;
    const componentRows = line.components;

    if (line.kind === 'COMBO') {
      const comboId = line.refId;
      const totalCommission = componentRows.reduce(
        (acc, component) => acc + (component.commissionAmount ?? 0),
        0
      );
      // Percentual efetivo do combo: comissão total sobre o preço final da
      // linha — é o número que a conclusão usa para validar a divisão.
      const effectivePercent =
        line.finalPrice > 0 && totalCommission > 0
          ? Math.round((totalCommission / line.finalPrice) * 10000) / 100
          : null;

      rows.push({
        kind: 'COMBO',
        serviceId: null,
        comboId,
        name: line.name,
        unitListPrice: line.unitListPrice,
        quantity: line.quantity,
        listPrice: line.listPrice,
        discountAmount: line.discountAmount,
        finalPrice: line.finalPrice,
        durationMinutes: line.durationMinutes,
        promotionId: offer?.promotionId ?? null,
        promotionName: offer?.promotionName ?? null,
        promotionCode: offer?.promotionCode ?? null,
        promotionRule: offer?.rule ?? null,
        commissionPercent: effectivePercent,
        commissionAmount: totalCommission || null,
        sortOrder: index,
      });

      componentRows.forEach((component, componentIndex) => {
        rows.push({
          kind: 'COMPONENT',
          serviceId: component.serviceId,
          comboId,
          name: component.name,
          unitListPrice: component.listPrice,
          quantity: line.quantity,
          listPrice: component.listPrice,
          discountAmount: component.discountShare,
          finalPrice: component.finalPrice,
          durationMinutes: component.durationMinutes,
          promotionId: offer?.promotionId ?? null,
          promotionName: offer?.promotionName ?? null,
          promotionCode: offer?.promotionCode ?? null,
          promotionRule: offer?.rule ?? null,
          commissionPercent: component.commissionPercentApplied,
          commissionAmount: component.commissionAmount,
          sortOrder: (index + 1) * 100 + componentIndex,
        });
      });
      return;
    }

    const service = componentRows[0];
    rows.push({
      kind: 'SERVICE',
      serviceId: line.refId,
      comboId: null,
      name: line.name,
      unitListPrice: line.unitListPrice,
      quantity: line.quantity,
      listPrice: line.listPrice,
      discountAmount: line.discountAmount,
      finalPrice: line.finalPrice,
      durationMinutes: line.durationMinutes,
      promotionId: offer?.promotionId ?? null,
      promotionName: offer?.promotionName ?? null,
      promotionCode: offer?.promotionCode ?? null,
      promotionRule: offer?.rule ?? null,
      commissionPercent: service?.commissionPercent ?? null,
      commissionAmount: service?.commissionAmount ?? null,
      sortOrder: index,
    });
  });

  void appointmentId;
  void barbershopId;
  return rows;
}

/** Snapshot JSON gravado em `appointments.pricingSnapshot` (imutável). */
export function buildPricingSnapshot(pricing: AppointmentPricing): Record<string, unknown> {
  return {
    version: 1,
    currency: 'BRL',
    calculatedAt: pricing.at.toISOString(),
    listTotal: pricing.result.listTotal,
    discountTotal: pricing.result.discountTotal,
    total: pricing.result.total,
    durationMinutes: pricing.durationMinutes,
    lines: pricing.result.lines.map((line) => ({
      kind: line.kind,
      refId: line.refId,
      name: line.name,
      quantity: line.quantity,
      listPrice: line.listPrice,
      discountAmount: line.discountAmount,
      finalPrice: line.finalPrice,
      durationMinutes: line.durationMinutes,
      components: line.components.map((component) => ({
        serviceId: component.serviceId,
        name: component.name,
        listPrice: component.listPrice,
        discountShare: component.discountShare,
        finalPrice: component.finalPrice,
        commissionPercent: component.commissionPercentApplied,
        commissionAmount: component.commissionAmount,
      })),
      offers: line.appliedOffers.map((offer) => ({
        promotionId: offer.promotionId,
        name: offer.promotionName,
        code: offer.promotionCode,
        type: offer.type,
        value: offer.value,
        discount: offer.discount,
        rule: offer.rule,
      })),
    })),
    appliedPromotions: pricing.result.appliedPromotions,
    rejectedPromotions: pricing.result.rejectedPromotions,
  };
}

/**
 * Consome o uso das promoções aplicadas — **atômico**.
 *
 * O lock de linha já foi feito em `priceAppointment`; aqui revalidamos os
 * limites e gravamos `voucher_usages` + incrementamos `used_count` com uma
 * guarda (`updateMany`) que impede estourar `maxUses`.
 */
export async function consumePromotionUsages(
  tx: AppTx,
  input: {
    barbershopId: string;
    /** Agendamento que consumiu a promoção (null na fila/walk-in). */
    appointmentId?: string | null;
    clientId?: string | null;
    pricing: AppointmentPricing;
  }
): Promise<void> {
  const applied = input.pricing.result.appliedPromotions;
  if (applied.length === 0) return;

  const clientId = input.clientId ?? null;

  for (const promo of applied) {
    const voucher = await tx.voucher.findUnique({
      where: { id: promo.promotionId },
      select: {
        id: true,
        barbershopId: true,
        maxUses: true,
        usedCount: true,
        perClientLimit: true,
        deletedAt: true,
        state: true,
        isActive: true,
      },
    });
    if (!voucher || voucher.deletedAt) {
      throw new AppError('Promoção indisponível', 409, undefined, 'PROMOTION_UNAVAILABLE');
    }
    if (voucher.barbershopId !== input.barbershopId) {
      throw new AppError('Promoção não pertence a este salão', 403);
    }
    if (voucher.maxUses !== null && voucher.usedCount >= voucher.maxUses) {
      throw new AppError(
        `A promoção "${promo.promotionName ?? promo.promotionCode ?? voucher.id}" atingiu o limite de uso`,
        409,
        undefined,
        'PROMOTION_LIMIT_REACHED'
      );
    }

    if (clientId && voucher.perClientLimit > 0) {
      const clientUsages = await tx.voucherUsage.count({
        where: { voucherId: voucher.id, clientId, cancelledAt: null },
      });
      if (clientUsages >= voucher.perClientLimit) {
        throw new AppError(
          `A promoção "${promo.promotionName ?? promo.promotionCode ?? voucher.id}" atingiu o limite por cliente`,
          409,
          undefined,
          'PROMOTION_CLIENT_LIMIT_REACHED'
        );
      }
    }

    await tx.voucherUsage.create({
      data: {
        voucherId: voucher.id,
        clientId,
        appointmentId: input.appointmentId ?? null,
        discountAmount: promo.discount,
        promotionSnapshot: {
          promotionId: promo.promotionId,
          name: promo.promotionName,
          code: promo.promotionCode,
          discount: promo.discount,
        },
      },
    });

    const consumed = await tx.voucher.updateMany({
      where: {
        id: voucher.id,
        OR: [{ maxUses: null }, { usedCount: { lt: voucher.maxUses ?? 0 } }],
      },
      data: { usedCount: { increment: 1 } },
    });
    if (consumed.count !== 1) {
      throw new AppError(
        `A promoção "${promo.promotionName ?? promo.promotionCode ?? voucher.id}" atingiu o limite de uso`,
        409,
        undefined,
        'PROMOTION_LIMIT_REACHED'
      );
    }
  }
}

/**
 * Devolve o uso das promoções (cancelamento / no-show).
 *
 * O uso é **marcado** como cancelado (`cancelled_at`) e o `used_count` volta —
 * assim o limite volta a valer sem apagar o histórico.
 */
export async function refundPromotionUsages(
  tx: AppTx,
  appointmentId: string
): Promise<void> {
  const usages = await tx.voucherUsage.findMany({
    where: { appointmentId, cancelledAt: null },
    select: { id: true, voucherId: true, discountAmount: true },
  });
  if (usages.length === 0) return;

  for (const usage of usages) {
    await tx.voucherUsage.update({
      where: { id: usage.id },
      data: { cancelledAt: new Date() },
    });
    const voucher = await tx.voucher.findUnique({
      where: { id: usage.voucherId },
      select: { usedCount: true },
    });
    if (!voucher) continue;
    await tx.voucher.updateMany({
      where: { id: usage.voucherId, usedCount: { gt: 0 } },
      data: { usedCount: { decrement: 1 } },
    });
  }
}
