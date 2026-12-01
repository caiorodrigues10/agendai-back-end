/**
 * Motor de preço (puro — sem I/O, sem banco, sem data do sistema).
 *
 * Recebe o carrinho (apenas **ids**) + os snapshots do catálogo e devolve:
 * preço de tabela, ofertas aplicadas, desconto, total e os motivos de não
 * aplicação. É a **única** fonte de preço do produto: o mesmo motor roda no
 * preview público, na criação do agendamento (painel e agenda pública) e na
 * conclusão da fila.
 *
 * Regras implementadas (ver `docs/COMBOS_PROMOCOES.md`):
 *  · o preço é sempre do servidor — o cliente nunca envia valor;
 *  · por padrão **não empilha**: vale a melhor oferta (maior desconto em R$);
 *  · promoções `stackable` somam entre si, sobre o saldo restante;
 *  · combo + promoção só quando a promoção é explicitamente aplicável ao combo
 *    (escopo `COMBOS` ou `ALL`);
 *  · o preço final nunca é negativo e `soma das linhas == total`;
 *  · arredondamento em centavos, determinístico.
 */

import {
  clampDiscount,
  fromCents,
  percentOfCents,
  toCents,
} from './money';
import {
  getCivilDateTime,
  isWithinTimeWindow,
  isWithinWeekdays,
} from './civilTime';
import { commissionAmount } from '@/modules/financial/ledger/commissionMath';
import type {
  AppliedOffer,
  ComboSnapshot,
  PricedComponent,
  PricedLine,
  PricingChannel,
  PricingError,
  PricingRequest,
  PricingResult,
  PromotionRejectionCode,
  PromotionSnapshot,
  ServiceSnapshot,
} from './types';

/** Motivos de recusa (textos em pt-BR, usados na UI e nos relatórios). */
export const PROMOTION_REJECTION_REASONS = {
  DRAFT: 'Promoção em rascunho',
  PAUSED: 'Promoção pausada',
  DELETED: 'Promoção excluída',
  NOT_STARTED: 'Promoção ainda não começou',
  EXPIRED: 'Promoção expirada',
  CODE_MISMATCH: 'Cupom não confere com a promoção',
  REQUIRES_CODE: 'Promoção automática não aceita cupom',
  WEEKDAY: 'Promoção não vale neste dia da semana',
  TIME_WINDOW: 'Promoção não vale neste horário',
  CHANNEL: 'Promoção não vale neste canal',
  PROFESSIONAL: 'Promoção não vale para este profissional',
  FIRST_APPOINTMENT_ONLY: 'Promoção válida apenas no primeiro agendamento',
  EXHAUSTED: 'Promoção esgotada',
  CLIENT_LIMIT: 'Promoção atingiu o limite por cliente',
  TARGET: 'Promoção não se aplica aos itens do carrinho',
  NOT_APPLICABLE_TO_COMBO: 'Promoção não se aplica a combos',
  NO_DISCOUNT: 'Promoção não gera desconto',
  NOT_BEST: 'Outra promoção do carrinho offers mais desconto',
  NO_BALANCE: 'Sem saldo para aplicar a promoção',
} as const satisfies Record<PromotionRejectionCode, string>;

export type { PromotionRejectionCode };

interface EvaluatedPromotion {
  promo: PromotionSnapshot;
  /** Motivo global de recusa (independe da linha). */
  globalReason: PromotionRejectionCode | null;
  /** Linhas onde a promoção pode entrar. */
  eligibleLines: PricedLine[];
  /** Motivos de não aplicação por linha (para o motivo agregado final). */
  lineReasons: Set<PromotionRejectionCode>;
}

function effectiveState(promo: PromotionSnapshot): 'DRAFT' | 'ACTIVE' | 'PAUSED' {
  if (promo.state) return promo.state;
  return promo.isActive ? 'ACTIVE' : 'PAUSED';
}

/**
 * Condições que não dependem da linha do carrinho (estado, período, cupom,
 * canal, dia, horário, profissional, primeiro agendamento e limites).
 */
function checkGlobalConditions(
  promo: PromotionSnapshot,
  request: PricingRequest,
  civil: { weekday: number; minutes: number }
): PromotionRejectionCode | null {
  if (promo.deleted) return 'DELETED';
  const state = effectiveState(promo);
  if (state === 'DRAFT') return 'DRAFT';
  if (state === 'PAUSED') return 'PAUSED';

  const at = request.at.getTime();
  if (at < promo.startAt.getTime()) return 'NOT_STARTED';
  if (at > promo.endAt.getTime()) return 'EXPIRED';

  const coupon = (request.couponCode ?? '').trim().toUpperCase();
  const promoCode = (promo.code ?? '').trim().toUpperCase();
  if (coupon) {
    if (!promoCode || promoCode !== coupon) return 'CODE_MISMATCH';
  } else if (promoCode) {
    return 'REQUIRES_CODE';
  }

  if (!isWithinWeekdays(civil.weekday, promo.weekdays ?? [])) return 'WEEKDAY';
  if (!isWithinTimeWindow(civil.minutes, promo.startMinutes, promo.endMinutes)) return 'TIME_WINDOW';

  if (promo.channels && promo.channels.length > 0) {
    if (!promo.channels.includes(request.channel)) return 'CHANNEL';
  }

  if (promo.professionalIds && promo.professionalIds.length > 0) {
    if (!request.staffId || !promo.professionalIds.includes(request.staffId)) return 'PROFESSIONAL';
  }

  if (promo.firstAppointmentOnly && (promo.clientAppointmentCount ?? 0) > 0) {
    return 'FIRST_APPOINTMENT_ONLY';
  }

  if (promo.maxUses !== null && promo.maxUses !== undefined && promo.usedCount >= promo.maxUses) {
    return 'EXHAUSTED';
  }
  if (promo.perClientLimit > 0 && (promo.clientUsageCount ?? 0) >= promo.perClientLimit) {
    return 'CLIENT_LIMIT';
  }
  return null;
}

/** A promoção alcança a linha? (escopo + alvo). Devolve o motivo se não alcança. */
function lineMismatchReason(
  promo: PromotionSnapshot,
  line: PricedLine,
  service: ServiceSnapshot | null
): PromotionRejectionCode | null {
  const scope = promo.scope ?? 'SERVICES';
  const targets = promo.targetIds ?? [];

  if (line.kind === 'COMBO') {
    // Combo só é alcançado por promoção explicitamente aplicável a combos.
    if (scope === 'COMBOS') {
      return targets.length === 0 || targets.includes(line.refId) ? null : 'TARGET';
    }
    if (scope === 'ALL') return null;
    return 'NOT_APPLICABLE_TO_COMBO';
  }

  if (scope === 'ALL') return null;
  if (scope === 'COMBOS') return 'TARGET';
  if (scope === 'CATEGORIES') {
    if (!service || !service.categoryId) return 'TARGET';
    return targets.length === 0 || targets.includes(service.categoryId) ? null : 'TARGET';
  }
  // SERVICES
  return targets.length === 0 || targets.includes(line.refId) ? null : 'TARGET';
}

/** Snapshot da regra aplicada (imutável no agendamento). */
function ruleSnapshot(promo: PromotionSnapshot): Record<string, unknown> {
  return {
    promotionId: promo.id,
    name: promo.name,
    code: promo.code,
    type: promo.type,
    value: promo.value,
    scope: promo.scope ?? 'SERVICES',
    targetIds: promo.targetIds ?? [],
    stackable: promo.stackable,
    weekdays: promo.weekdays ?? [],
    startMinutes: promo.startMinutes,
    endMinutes: promo.endMinutes,
    firstAppointmentOnly: promo.firstAppointmentOnly,
    professionalIds: promo.professionalIds ?? [],
    channels: promo.channels ?? [],
    startAt: promo.startAt.toISOString(),
    endAt: promo.endAt.toISOString(),
    maxUses: promo.maxUses,
    perClientLimit: promo.perClientLimit,
  };
}

function discountCentsFor(promo: PromotionSnapshot, baseCents: number): number {
  if (baseCents <= 0) return 0;
  if (promo.type === 'PERCENT') return percentOfCents(baseCents, promo.value);
  return clampDiscount(toCents(promo.value), baseCents);
}

/** Monta a linha de um serviço avulso. */
function buildServiceLine(
  service: ServiceSnapshot,
  quantity: number
): PricedLine {
  const unitCents = toCents(service.price);
  const listCents = unitCents * quantity;
  return {
    kind: 'SERVICE',
    refId: service.id,
    name: service.name,
    quantity,
    unitListPrice: fromCents(unitCents),
    listPrice: fromCents(listCents),
    discountAmount: 0,
    finalPrice: fromCents(listCents),
    durationMinutes: service.avgTimeMinutes * quantity,
    // A linha de serviço carrega um único "componente" — é ele que recebe o
    // rateio de comissão quando a promoção for aplicada.
    components: [
      {
        serviceId: service.id,
        name: service.name,
        listPrice: fromCents(listCents),
        durationMinutes: service.avgTimeMinutes * quantity,
        commissionPercent: service.commissionPercent,
        discountShare: 0,
        finalPrice: fromCents(listCents),
        commissionPercentApplied: null,
        commissionAmount: null,
      },
    ],
    appliedOffers: [],
    rejectionReasons: [],
  };
}

/** Monta a linha de um combo (expande os componentes e o preço). */
function buildComboLine(
  combo: ComboSnapshot,
  components: Array<{ service: ServiceSnapshot; variationId: string | null }>,
  quantity: number
): PricedLine {
  const sumCents = components.reduce((acc, c) => acc + toCents(c.service.price), 0);
  let unitCents: number;
  if (combo.discountPercent !== null && combo.discountPercent !== undefined) {
    const discountCents = percentOfCents(sumCents, combo.discountPercent);
    unitCents = sumCents - discountCents;
  } else {
    unitCents = toCents(combo.comboPrice);
  }
  const listCents = unitCents * quantity;
  const duration =
    combo.durationMinutes !== null && combo.durationMinutes !== undefined
      ? combo.durationMinutes
      : components.reduce((acc, c) => acc + c.service.avgTimeMinutes, 0);

  return {
    kind: 'COMBO',
    refId: combo.id,
    name: combo.name,
    quantity,
    unitListPrice: fromCents(unitCents),
    listPrice: fromCents(listCents),
    discountAmount: 0,
    finalPrice: fromCents(listCents),
    durationMinutes: duration * quantity,
    components: components.map((c, index) => ({
      serviceId: c.service.id,
      name: c.service.name,
      listPrice: fromCents(toCents(c.service.price)),
      durationMinutes: c.service.avgTimeMinutes,
      commissionPercent: c.service.commissionPercent,
      discountShare: 0,
      finalPrice: fromCents(toCents(c.service.price)),
      commissionPercentApplied: null,
      commissionAmount: null,
    })),
    appliedOffers: [],
    rejectionReasons: [],
  };
}

/**
 * Rateia o **preço final pago** entre os componentes do combo, proporcional ao
 * preço de tabela de cada serviço, e calcula a comissão de cada um.
 *
 * O rateio usa o preço de tabela como **peso** (conforme a regra: "rateio
 * proporcional ao preço de tabela de cada serviço"). O resíduo de centavos vai
 * para o componente de maior preço — assim a soma das parcelas é exatamente o
 * final da linha e a soma das linhas continua == total.
 *
 * `discountShare` é a diferença entre o preço de tabela do serviço e a sua
 * parcela: ele soma o desconto do próprio combo (quando o preço fixo é menor
 * que a soma dos serviços) **mais** o desconto da promoção aplicado na linha.
 */
export function distributeComboShares(line: PricedLine): PricedComponent[] {
  if (line.kind !== 'COMBO' || line.components.length === 0) return line.components;

  const totalListCents = line.components.reduce((acc, c) => acc + toCents(c.listPrice), 0);
  const finalCents = Math.max(toCents(line.finalPrice), 0);

  if (totalListCents <= 0) return line.components;

  const shares = line.components.map((c) => {
    const componentCents = toCents(c.listPrice);
    const share = Math.round((finalCents * componentCents) / totalListCents);
    return { component: c, share };
  });

  const distributed = shares.reduce((acc, s) => acc + s.share, 0);
  const residual = finalCents - distributed;
  if (residual !== 0) {
    let biggestIndex = 0;
    for (let i = 1; i < shares.length; i += 1) {
      if (toCents(shares[i].component.listPrice) > toCents(shares[biggestIndex].component.listPrice)) {
        biggestIndex = i;
      }
    }
    shares[biggestIndex] = {
      ...shares[biggestIndex],
      share: shares[biggestIndex].share + residual,
    };
  }

  return shares.map(({ component, share }) => {
    const finalPrice = fromCents(share);
    const discountShare = fromCents(toCents(component.listPrice) - share);
    const pct = component.commissionPercent > 0 ? component.commissionPercent : null;
    return {
      ...component,
      discountShare,
      finalPrice,
      commissionPercentApplied: pct,
      commissionAmount: pct === null ? null : commissionAmount(finalPrice, pct),
    };
  });
}

/**
 * Calcula o preço do carrinho. Função pura: mesmo input ⇒ mesmo output.
 */
export function priceCart(request: PricingRequest): PricingResult {
  const civil = getCivilDateTime(request.at);
  const serviceById = new Map(request.services.map((s) => [s.id, s]));
  const comboById = new Map(request.combos.map((c) => [c.id, c]));

  const errors: PricingError[] = [];
  const rejectedPromotions: PricingResult['rejectedPromotions'] = [];
  const lines: PricedLine[] = [];

  for (const item of request.items) {
    const quantity = item.quantity ?? 1;
    if (!Number.isInteger(quantity) || quantity < 1) {
      errors.push({
        code: 'INVALID_QUANTITY',
        message: 'Quantidade inválida',
        refId: item.refId,
      });
      continue;
    }

    if (item.kind === 'SERVICE') {
      const service = serviceById.get(item.refId);
      if (!service) {
        errors.push({ code: 'SERVICE_NOT_FOUND', message: 'Serviço não encontrado', refId: item.refId });
        continue;
      }
      if (!service.active) {
        errors.push({ code: 'SERVICE_INACTIVE', message: 'Serviço indisponível', refId: item.refId });
        continue;
      }
      if (request.channel === 'PUBLIC' && !service.publicBookable) {
        errors.push({
          code: 'SERVICE_NOT_BOOKABLE',
          message: 'Este atendimento não está disponível para agendamento público',
          refId: item.refId,
        });
        continue;
      }
      lines.push(buildServiceLine(service, quantity));
      continue;
    }

    // COMBO
    const combo = comboById.get(item.refId);
    if (!combo) {
      errors.push({ code: 'COMBO_NOT_FOUND', message: 'Combo não encontrado', refId: item.refId });
      continue;
    }
    if (combo.deleted) {
      errors.push({ code: 'COMBO_DELETED', message: 'Combo indisponível', refId: item.refId });
      continue;
    }
    if (!combo.active) {
      errors.push({ code: 'COMBO_INACTIVE', message: 'Combo inativo', refId: item.refId });
      continue;
    }
    const at = request.at.getTime();
    if (combo.validFrom && at < combo.validFrom.getTime()) {
      errors.push({ code: 'COMBO_NOT_STARTED', message: 'Combo ainda não disponível', refId: item.refId });
      continue;
    }
    if (combo.validUntil && at > combo.validUntil.getTime()) {
      errors.push({ code: 'COMBO_EXPIRED', message: 'Combo expirado', refId: item.refId });
      continue;
    }
    const components: Array<{ service: ServiceSnapshot; variationId: string | null }> = [];
    let broken = false;
    for (const comboItem of combo.items) {
      const service = serviceById.get(comboItem.serviceId);
      if (!service || !service.active) {
        errors.push({
          code: 'COMBO_SERVICE_UNAVAILABLE',
          message: `O combo "${combo.name}" tem um serviço indisponível`,
          refId: item.refId,
        });
        broken = true;
        break;
      }
      components.push({ service, variationId: comboItem.variationId });
    }
    if (broken) continue;
    if (components.length < 2) {
      errors.push({
        code: 'COMBO_INVALID',
        message: `O combo "${combo.name}" precisa de pelo menos 2 serviços`,
        refId: item.refId,
      });
      continue;
    }
    lines.push(buildComboLine(combo, components, quantity));
  }

  // ─── Ofertas ──────────────────────────────────────────────────────────────
  const evaluated: EvaluatedPromotion[] = request.promotions.map((promo) => {
    const globalReason = checkGlobalConditions(promo, request, civil);
    return { promo, globalReason, eligibleLines: [], lineReasons: new Set<PromotionRejectionCode>() };
  });

  for (const item of evaluated) {
    if (item.globalReason) {
      rejectedPromotions.push({
        promotionId: item.promo.id,
        promotionName: item.promo.name,
        promotionCode: item.promo.code,
        reason: PROMOTION_REJECTION_REASONS[item.globalReason],
        reasonCode: item.globalReason,
      });
      continue;
    }
    for (const line of lines) {
      const service = line.kind === 'SERVICE' ? serviceById.get(line.refId) ?? null : null;
      const mismatch = lineMismatchReason(item.promo, line, service);
      if (mismatch === null) {
        item.eligibleLines.push(line);
      } else {
        item.lineReasons.add(mismatch);
      }
    }
    if (item.eligibleLines.length === 0) {
      // Motivo mais específico primeiro: "não vale para combo" explica melhor
      // do que "não se aplica aos itens do carrinho".
      const reason: PromotionRejectionCode = item.lineReasons.has('NOT_APPLICABLE_TO_COMBO')
        ? 'NOT_APPLICABLE_TO_COMBO'
        : 'TARGET';
      rejectedPromotions.push({
        promotionId: item.promo.id,
        promotionName: item.promo.name,
        promotionCode: item.promo.code,
        reason: PROMOTION_REJECTION_REASONS[reason],
        reasonCode: reason,
      });
    }
  }

  // Aplicação: melhor oferta não-empilhável + soma das empilháveis.
  for (const line of lines) {
    const lineCents = toCents(line.listPrice);
    const candidates = evaluated
      .filter((item) => item.globalReason === null && item.eligibleLines.includes(line))
      .map((item) => ({
        item,
        discountCents: discountCentsFor(item.promo, lineCents),
      }))
      .filter((candidate) => candidate.discountCents > 0);

    const nonStackable = candidates
      .filter((candidate) => !candidate.item.promo.stackable)
      .sort((a, b) => b.discountCents - a.discountCents || a.item.promo.id.localeCompare(b.item.promo.id));
    const stackable = candidates
      .filter((candidate) => candidate.item.promo.stackable)
      .sort((a, b) => a.item.promo.id.localeCompare(b.item.promo.id));

    const offers: AppliedOffer[] = [];
    let remaining = lineCents;

    const best = nonStackable[0];
    if (best) {
      offers.push({
        promotionId: best.item.promo.id,
        promotionName: best.item.promo.name,
        promotionCode: best.item.promo.code,
        type: best.item.promo.type,
        value: best.item.promo.value,
        discount: fromCents(best.discountCents),
        rule: ruleSnapshot(best.item.promo),
      });
      remaining -= best.discountCents;
      for (const loser of nonStackable.slice(1)) {
        line.rejectionReasons.push(PROMOTION_REJECTION_REASONS.NOT_BEST);
        void loser;
      }
    }

    for (const candidate of stackable) {
      const applied = Math.min(candidate.discountCents, Math.max(remaining, 0));
      if (applied <= 0) {
        line.rejectionReasons.push(PROMOTION_REJECTION_REASONS.NO_BALANCE);
        continue;
      }
      offers.push({
        promotionId: candidate.item.promo.id,
        promotionName: candidate.item.promo.name,
        promotionCode: candidate.item.promo.code,
        type: candidate.item.promo.type,
        value: candidate.item.promo.value,
        discount: fromCents(applied),
        rule: ruleSnapshot(candidate.item.promo),
      });
      remaining -= applied;
    }

    const discountCents = lineCents - Math.max(remaining, 0);
    line.discountAmount = fromCents(discountCents);
    line.finalPrice = fromCents(Math.max(lineCents - discountCents, 0));
    line.appliedOffers = offers;

    if (line.kind === 'COMBO') {
      line.components = distributeComboShares(line);
    } else if (line.components.length === 1) {
      // Serviço avulso: o rateio de comissão incide sobre o preço final da
      // linha (já com o desconto da promoção).
      const component = line.components[0];
      const pct = component.commissionPercent > 0 ? component.commissionPercent : null;
      line.components = [
        {
          ...component,
          discountShare: line.discountAmount,
          finalPrice: line.finalPrice,
          commissionPercentApplied: pct,
          commissionAmount: pct === null ? null : commissionAmount(line.finalPrice, pct),
        },
      ];
    }
  }

  const listTotalCents = lines.reduce((acc, line) => acc + toCents(line.listPrice), 0);
  const discountTotalCents = lines.reduce((acc, line) => acc + toCents(line.discountAmount), 0);
  const totalCents = Math.max(listTotalCents - discountTotalCents, 0);

  const appliedPromotionsMap = new Map<string, PricingResult['appliedPromotions'][number]>();
  for (const line of lines) {
    for (const offer of line.appliedOffers) {
      const current = appliedPromotionsMap.get(offer.promotionId);
      if (current) {
        current.discount = fromCents(toCents(current.discount) + toCents(offer.discount));
      } else {
        appliedPromotionsMap.set(offer.promotionId, {
          promotionId: offer.promotionId,
          promotionName: offer.promotionName,
          promotionCode: offer.promotionCode,
          discount: offer.discount,
        });
      }
    }
  }

  return {
    lines,
    listTotal: fromCents(listTotalCents),
    discountTotal: fromCents(discountTotalCents),
    total: fromCents(totalCents),
    durationMinutes: lines.reduce((acc, line) => acc + line.durationMinutes, 0),
    appliedPromotions: [...appliedPromotionsMap.values()],
    rejectedPromotions,
    errors,
    currency: 'BRL',
    calculatedAt: request.at.toISOString(),
  };
}

/** Verificação interna: a soma das linhas tem de bater com o total. */
export function assertLinesSumEqualsTotal(result: PricingResult): void {
  const linesCents = result.lines.reduce((acc, line) => acc + toCents(line.finalPrice), 0);
  if (linesCents !== toCents(result.total)) {
    throw new Error(
      `Inconsistência no cálculo: soma das linhas (${fromCents(linesCents)}) != total (${result.total})`
    );
  }
}
