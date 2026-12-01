/// <reference types="vitest/globals" />

/**
 * Motor de preço — suíte unitária.
 *
 * Cobre: percentual, fixo, melhor oferta, empilhamento, piso em R$ 0,
 * arredondamento em centavos, combo + promoção, dia/horário no fuso
 * America/Sao_Paulo (incluindo virada de dia), primeiro agendamento, limites
 * (total e por cliente), cupom inválido/expirado/esgotado e a invariante
 * "soma das linhas == total".
 */

import { priceCart, assertLinesSumEqualsTotal, PROMOTION_REJECTION_REASONS } from './pricingEngine';
import type {
  ComboSnapshot,
  PricingRequest,
  PromotionSnapshot,
  ServiceSnapshot,
} from './types';

const SHOP = 'shop-1';

function service(overrides: Partial<ServiceSnapshot> = {}): ServiceSnapshot {
  return {
    id: 'svc-corte',
    name: 'Corte',
    price: 40,
    avgTimeMinutes: 30,
    categoryId: 'cat-1',
    active: true,
    publicBookable: true,
    commissionPercent: 0,
    ...overrides,
  };
}

function combo(overrides: Partial<ComboSnapshot> = {}): ComboSnapshot {
  return {
    id: 'combo-1',
    name: 'Combo Corte + Barba',
    description: null,
    comboPrice: 60,
    discountPercent: null,
    durationMinutes: null,
    validFrom: null,
    validUntil: null,
    eligibleProfessionalIds: [],
    active: true,
    deleted: false,
    items: [
      { serviceId: 'svc-corte', variationId: null },
      { serviceId: 'svc-barba', variationId: null },
    ],
    ...overrides,
  };
}

function promotion(overrides: Partial<PromotionSnapshot> = {}): PromotionSnapshot {
  return {
    id: 'promo-1',
    name: 'Promoção de teste',
    code: null,
    type: 'PERCENT',
    value: 10,
    scope: 'ALL',
    targetIds: [],
    stackable: false,
    state: 'ACTIVE',
    isActive: true,
    weekdays: [],
    startMinutes: null,
    endMinutes: null,
    firstAppointmentOnly: false,
    professionalIds: [],
    channels: [],
    maxUses: null,
    usedCount: 0,
    perClientLimit: 0,
    startAt: new Date('2026-01-01T00:00:00.000Z'),
    endAt: new Date('2027-01-01T00:00:00.000Z'),
    clientUsageCount: 0,
    clientAppointmentCount: 0,
    deleted: false,
    ...overrides,
  };
}

function request(overrides: Partial<PricingRequest> = {}): PricingRequest {
  return {
    items: [{ kind: 'SERVICE', refId: 'svc-corte' }],
    at: new Date('2026-06-10T13:00:00.000Z'),
    channel: 'PUBLIC',
    services: [service(), service({ id: 'svc-barba', name: 'Barba', price: 30, avgTimeMinutes: 20 })],
    combos: [combo()],
    promotions: [],
    ...overrides,
  };
}

describe('pricingEngine — preço de tabela', () => {
  it('calcula o total a partir do preço de catálogo (o cliente não envia preço)', () => {
    const result = priceCart(request());

    expect(result.errors).toEqual([]);
    expect(result.listTotal).toBe(40);
    expect(result.discountTotal).toBe(0);
    expect(result.total).toBe(40);
    expect(result.lines[0].listPrice).toBe(40);
    expect(result.lines[0].finalPrice).toBe(40);
  });

  it('multiplica pela quantidade e soma as linhas', () => {
    const result = priceCart(
      request({
        items: [
          { kind: 'SERVICE', refId: 'svc-corte', quantity: 2 },
          { kind: 'SERVICE', refId: 'svc-barba' },
        ],
      })
    );

    expect(result.listTotal).toBe(110);
    expect(result.total).toBe(110);
    expect(result.durationMinutes).toBe(80);
  });

  it('rejeita serviço inexistente, inativo e não agendável no público', () => {
    const missing = priceCart(request({ items: [{ kind: 'SERVICE', refId: 'nao-existe' }] }));
    expect(missing.errors[0].code).toBe('SERVICE_NOT_FOUND');

    const inactive = priceCart(
      request({
        items: [{ kind: 'SERVICE', refId: 'svc-corte' }],
        services: [service({ active: false })],
      })
    );
    expect(inactive.errors[0].code).toBe('SERVICE_INACTIVE');

    const internal = priceCart(
      request({
        items: [{ kind: 'SERVICE', refId: 'svc-corte' }],
        services: [service({ publicBookable: false })],
      })
    );
    expect(internal.errors[0].code).toBe('SERVICE_NOT_BOOKABLE');

    // No painel (canal OWNER) o serviço interno é aceitável.
    const owner = priceCart(
      request({
        channel: 'OWNER',
        items: [{ kind: 'SERVICE', refId: 'svc-corte' }],
        services: [service({ publicBookable: false })],
      })
    );
    expect(owner.errors).toEqual([]);
  });
});

describe('pricingEngine — promoções percentual e fixa', () => {
  it('aplica desconto percentual arredondado em centavos', () => {
    const result = priceCart(
      request({ promotions: [promotion({ type: 'PERCENT', value: 15 })] })
    );

    // 40 × 15% = 6,00
    expect(result.discountTotal).toBe(6);
    expect(result.total).toBe(34);
    expect(result.lines[0].appliedOffers[0].discount).toBe(6);
  });

  it('aplica desconto fixo limitado ao preço de tabela', () => {
    const result = priceCart(
      request({ promotions: [promotion({ type: 'FIXED', value: 15 })] })
    );
    expect(result.discountTotal).toBe(15);
    expect(result.total).toBe(25);

    const bigger = priceCart(
      request({ promotions: [promotion({ type: 'FIXED', value: 500 })] })
    );
    expect(bigger.discountTotal).toBe(40);
    expect(bigger.total).toBe(0);
  });

  it('nunca deixa o preço final negativo (piso R$ 0)', () => {
    const result = priceCart(
      request({ promotions: [promotion({ type: 'FIXED', value: 999 })] })
    );
    expect(result.total).toBe(0);
    expect(result.lines[0].finalPrice).toBe(0);
    assertLinesSumEqualsTotal(result);
  });

  it('arredonda em centavos de forma determinística (0,1 + 0,2)', () => {
    const result = priceCart(
      request({
        items: [{ kind: 'SERVICE', refId: 'svc-corte', quantity: 3 }],
        services: [service({ price: 0.1 })],
        promotions: [promotion({ type: 'PERCENT', value: 50 })],
      })
    );
    // 0,30 × 50% = 0,15
    expect(result.listTotal).toBe(0.3);
    expect(result.discountTotal).toBe(0.15);
    expect(result.total).toBe(0.15);
  });
});

describe('pricingEngine — melhor oferta e empilhamento', () => {
  it('não empilha por padrão: aplica a melhor oferta em R$', () => {
    const result = priceCart(
      request({
        promotions: [
          promotion({ id: 'promo-a', type: 'PERCENT', value: 10 }),
          promotion({ id: 'promo-b', type: 'FIXED', value: 25 }),
        ],
      })
    );

    expect(result.discountTotal).toBe(25);
    expect(result.lines[0].appliedOffers).toHaveLength(1);
    expect(result.lines[0].appliedOffers[0].promotionId).toBe('promo-b');
  });

  it('empilha apenas promoções stackable, sobre o saldo restante', () => {
    const result = priceCart(
      request({
        promotions: [
          promotion({ id: 'promo-a', type: 'FIXED', value: 10, stackable: true }),
          promotion({ id: 'promo-b', type: 'FIXED', value: 15, stackable: true }),
          promotion({ id: 'promo-c', type: 'FIXED', value: 30 }),
        ],
      })
    );

    // melhor não-empilhável (30) + empilhável promo-a (10) = 40 → promo-b fica sem saldo
    expect(result.discountTotal).toBe(40);
    expect(result.total).toBe(0);
    expect(result.lines[0].appliedOffers.map((o) => o.promotionId)).toEqual([
      'promo-c',
      'promo-a',
    ]);
    expect(result.lines[0].rejectionReasons).toContain(PROMOTION_REJECTION_REASONS.NO_BALANCE);
  });

  it('empilhável nunca ultrapassa o saldo restante', () => {
    const result = priceCart(
      request({
        promotions: [
          promotion({ id: 'promo-a', type: 'FIXED', value: 30 }),
          promotion({ id: 'promo-b', type: 'FIXED', value: 20, stackable: true }),
        ],
      })
    );

    expect(result.discountTotal).toBe(40);
    expect(result.total).toBe(0);
    const stackableOffer = result.lines[0].appliedOffers.find((o) => o.promotionId === 'promo-b');
    expect(stackableOffer?.discount).toBe(10);
  });
});

describe('pricingEngine — combo', () => {
  it('expande o combo, soma a duração dos serviços e usa o preço fixo', () => {
    const result = priceCart(request({ items: [{ kind: 'COMBO', refId: 'combo-1' }] }));

    expect(result.errors).toEqual([]);
    expect(result.lines[0].kind).toBe('COMBO');
    expect(result.lines[0].listPrice).toBe(60);
    expect(result.durationMinutes).toBe(50);
    expect(result.lines[0].components.map((c) => c.serviceId)).toEqual(['svc-corte', 'svc-barba']);
  });

  it('calcula o preço do combo com desconto percentual sobre a soma atual dos serviços', () => {
    const result = priceCart(
      request({
        items: [{ kind: 'COMBO', refId: 'combo-1' }],
        combos: [combo({ comboPrice: 0, discountPercent: 25 })],
      })
    );

    // (40 + 30) = 70 → 25% = 17,50 → 52,50
    expect(result.lines[0].listPrice).toBe(52.5);
  });

  it('rateia o preço final entre os componentes, proporcional ao preço de tabela', () => {
    const result = priceCart(
      request({
        items: [{ kind: 'COMBO', refId: 'combo-1' }],
        promotions: [promotion({ type: 'FIXED', value: 14 })],
      })
    );

    const [corte, barba] = result.lines[0].components;
    // Linha: 60 (preço fixo do combo) - 14 (promoção) = 46.
    // Rateio por preço de tabela (40 e 30): 46 × 40/70 = 26,29 ; 46 × 30/70 = 19,71.
    expect(corte.finalPrice).toBe(26.29);
    expect(barba.finalPrice).toBe(19.71);
    expect(corte.finalPrice + barba.finalPrice).toBe(result.lines[0].finalPrice);
    // O desconto por componente soma o desconto do combo (70 → 60) e o da promoção.
    expect(corte.discountShare + barba.discountShare).toBe(24);
  });

  it('calcula a comissão rateada por serviço (percentual do serviço)', () => {
    const result = priceCart(
      request({
        items: [{ kind: 'COMBO', refId: 'combo-1' }],
        services: [
          service({ commissionPercent: 10 }),
          service({ id: 'svc-barba', name: 'Barba', price: 30, avgTimeMinutes: 20, commissionPercent: 20 }),
        ],
      })
    );

    const [corte, barba] = result.lines[0].components;
    // 60 × 40/70 = 34,29 (10% = 3,43) ; 60 × 30/70 = 25,71 (20% = 5,14)
    expect(corte.commissionPercentApplied).toBe(10);
    expect(corte.commissionAmount).toBe(3.43);
    expect(barba.commissionPercentApplied).toBe(20);
    expect(barba.commissionAmount).toBe(5.14);
  });

  it('recusa combo inativo, expirado, com serviço indisponível ou sem 2 serviços', () => {
    const inactive = priceCart(
      request({ items: [{ kind: 'COMBO', refId: 'combo-1' }], combos: [combo({ active: false })] })
    );
    expect(inactive.errors[0].code).toBe('COMBO_INACTIVE');

    const expired = priceCart(
      request({
        items: [{ kind: 'COMBO', refId: 'combo-1' }],
        combos: [combo({ validUntil: new Date('2026-01-01T00:00:00.000Z') })],
      })
    );
    expect(expired.errors[0].code).toBe('COMBO_EXPIRED');

    const broken = priceCart(
      request({
        items: [{ kind: 'COMBO', refId: 'combo-1' }],
        services: [service()],
      })
    );
    expect(broken.errors[0].code).toBe('COMBO_SERVICE_UNAVAILABLE');

    const single = priceCart(
      request({
        items: [{ kind: 'COMBO', refId: 'combo-1' }],
        combos: [combo({ items: [{ serviceId: 'svc-corte', variationId: null }] })],
      })
    );
    expect(single.errors[0].code).toBe('COMBO_INVALID');
  });

  it('promoção de serviço NÃO alcança o combo; promoção de combo (e ALL) alcança', () => {
    const serviceScoped = priceCart(
      request({
        items: [{ kind: 'COMBO', refId: 'combo-1' }],
        promotions: [promotion({ scope: 'SERVICES', targetIds: ['svc-corte'] })],
      })
    );
    expect(serviceScoped.discountTotal).toBe(0);
    expect(serviceScoped.rejectedPromotions[0].reason).toBe(
      PROMOTION_REJECTION_REASONS.NOT_APPLICABLE_TO_COMBO
    );

    const comboScoped = priceCart(
      request({
        items: [{ kind: 'COMBO', refId: 'combo-1' }],
        promotions: [promotion({ scope: 'COMBOS', targetIds: ['combo-1'], value: 10 })],
      })
    );
    expect(comboScoped.discountTotal).toBe(6);
  });
});

describe('pricingEngine — condições', () => {
  it('respeita o dia da semana no fuso America/Sao_Paulo', () => {
    // 2026-06-10 é quarta-feira (UTC). 23:30 UTC de quarta = 20:30 de quarta em SP.
    const wednesday = priceCart(
      request({
        at: new Date('2026-06-10T23:30:00.000Z'),
        promotions: [promotion({ weekdays: [3] })],
      })
    );
    expect(wednesday.discountTotal).toBe(4);

    // 2026-06-11T01:00Z = 2026-06-10 22:00 em SP → ainda é quarta.
    const stillWednesday = priceCart(
      request({
        at: new Date('2026-06-11T01:00:00.000Z'),
        promotions: [promotion({ weekdays: [3] })],
      })
    );
    expect(stillWednesday.discountTotal).toBe(4);

    // 2026-06-11T02:00Z = 2026-06-10 23:00 em SP → quarta; 03:00Z = 00:00 de quinta.
    const thursday = priceCart(
      request({
        at: new Date('2026-06-11T03:00:00.000Z'),
        promotions: [promotion({ weekdays: [3] })],
      })
    );
    expect(thursday.discountTotal).toBe(0);
    expect(thursday.rejectedPromotions[0].reason).toBe(PROMOTION_REJECTION_REASONS.WEEKDAY);
  });

  it('respeita a janela de horário, inclusive virada de dia', () => {
    // 22:00–02:00 em SP: 2026-06-10T01:00Z = 2026-06-09 22:00 em SP (dentro).
    const inside = priceCart(
      request({
        at: new Date('2026-06-10T01:00:00.000Z'),
        promotions: [promotion({ startMinutes: 22 * 60, endMinutes: 2 * 60 })],
      })
    );
    expect(inside.discountTotal).toBe(4);

    // 12:00 em SP está fora de 22:00–02:00.
    const outside = priceCart(
      request({
        at: new Date('2026-06-10T15:00:00.000Z'),
        promotions: [promotion({ startMinutes: 22 * 60, endMinutes: 2 * 60 })],
      })
    );
    expect(outside.discountTotal).toBe(0);
    expect(outside.rejectedPromotions[0].reason).toBe(PROMOTION_REJECTION_REASONS.TIME_WINDOW);
  });

  it('aplica a condição de primeiro agendamento do cliente', () => {
    const primeiro = priceCart(
      request({ promotions: [promotion({ firstAppointmentOnly: true, clientAppointmentCount: 0 })] })
    );
    expect(primeiro.discountTotal).toBe(4);

    const segundo = priceCart(
      request({ promotions: [promotion({ firstAppointmentOnly: true, clientAppointmentCount: 1 })] })
    );
    expect(segundo.discountTotal).toBe(0);
    expect(segundo.rejectedPromotions[0].reason).toBe(
      PROMOTION_REJECTION_REASONS.FIRST_APPOINTMENT_ONLY
    );
  });

  it('respeita o canal (público x dono)', () => {
    const soPublico = priceCart(
      request({ channel: 'PUBLIC', promotions: [promotion({ channels: ['PUBLIC'] })] })
    );
    expect(soPublico.discountTotal).toBe(4);

    const soDono = priceCart(
      request({ channel: 'OWNER', promotions: [promotion({ channels: ['PUBLIC'] })] })
    );
    expect(soDono.discountTotal).toBe(0);
    expect(soDono.rejectedPromotions[0].reason).toBe(PROMOTION_REJECTION_REASONS.CHANNEL);
  });

  it('respeita profissionais específicos', () => {
    const comProf = priceCart(
      request({
        staffId: 'user-1',
        promotions: [promotion({ professionalIds: ['user-1'] })],
      })
    );
    expect(comProf.discountTotal).toBe(4);

    const semProf = priceCart(
      request({
        staffId: 'user-2',
        promotions: [promotion({ professionalIds: ['user-1'] })],
      })
    );
    expect(semProf.discountTotal).toBe(0);
    expect(semProf.rejectedPromotions[0].reason).toBe(PROMOTION_REJECTION_REASONS.PROFESSIONAL);
  });

  it('respeita limite total de usos e limite por cliente', () => {
    const esgotada = priceCart(
      request({ promotions: [promotion({ maxUses: 5, usedCount: 5 })] })
    );
    expect(esgotada.discountTotal).toBe(0);
    expect(esgotada.rejectedPromotions[0].reason).toBe(PROMOTION_REJECTION_REASONS.EXHAUSTED);

    const limiteCliente = priceCart(
      request({ promotions: [promotion({ perClientLimit: 1, clientUsageCount: 1 })] })
    );
    expect(limiteCliente.discountTotal).toBe(0);
    expect(limiteCliente.rejectedPromotions[0].reason).toBe(
      PROMOTION_REJECTION_REASONS.CLIENT_LIMIT
    );
  });

  it('recusa cupom inválido, expirado, esgotado e promoção sem cupom', () => {
    const codigoErrado = priceCart(
      request({
        couponCode: 'NAOEXISTE',
        promotions: [promotion({ code: 'VENHA' })],
      })
    );
    expect(codigoErrado.discountTotal).toBe(0);
    expect(codigoErrado.rejectedPromotions[0].reason).toBe(
      PROMOTION_REJECTION_REASONS.CODE_MISMATCH
    );

    const expirada = priceCart(
      request({
        couponCode: 'VENHA',
        promotions: [
          promotion({ code: 'VENHA', endAt: new Date('2026-01-01T00:00:00.000Z') }),
        ],
      })
    );
    expect(expirada.rejectedPromotions[0].reason).toBe(PROMOTION_REJECTION_REASONS.EXPIRED);

    const esgotada = priceCart(
      request({
        couponCode: 'VENHA',
        promotions: [promotion({ code: 'VENHA', maxUses: 1, usedCount: 1 })],
      })
    );
    expect(esgotada.rejectedPromotions[0].reason).toBe(PROMOTION_REJECTION_REASONS.EXHAUSTED);

    // Promoção automática não pode ser "usada" com um cupom qualquer.
    const automatica = priceCart(
      request({
        couponCode: 'VENHA',
        promotions: [promotion({ code: null })],
      })
    );
    expect(automatica.rejectedPromotions[0].reason).toBe(
      PROMOTION_REJECTION_REASONS.CODE_MISMATCH
    );
  });

  it('aceita o cupom case-insensitive', () => {
    const result = priceCart(
      request({
        couponCode: 'venha10',
        promotions: [promotion({ code: 'VENHA10' })],
      })
    );
    expect(result.discountTotal).toBe(4);
  });

  it('promoção em rascunho ou pausada não é aplicada', () => {
    const rascunho = priceCart(request({ promotions: [promotion({ state: 'DRAFT' })] }));
    expect(rascunho.discountTotal).toBe(0);
    expect(rascunho.rejectedPromotions[0].reason).toBe(PROMOTION_REJECTION_REASONS.DRAFT);

    const pausada = priceCart(request({ promotions: [promotion({ state: 'PAUSED' })] }));
    expect(pausada.rejectedPromotions[0].reason).toBe(PROMOTION_REJECTION_REASONS.PAUSED);
  });

  it('linha legada (sem state) usa isActive', () => {
    const legadaAtiva = priceCart(
      request({ promotions: [promotion({ state: null, isActive: true })] })
    );
    expect(legadaAtiva.discountTotal).toBe(4);

    const legadaInativa = priceCart(
      request({ promotions: [promotion({ state: null, isActive: false })] })
    );
    expect(legadaInativa.discountTotal).toBe(0);
  });
});

describe('pricingEngine — invariantes', () => {
  it('soma das linhas == total em todos os cenários', () => {
    const cenarios: PricingRequest[] = [
      request(),
      request({ promotions: [promotion({ type: 'PERCENT', value: 33 })] }),
      request({ items: [{ kind: 'COMBO', refId: 'combo-1' }], promotions: [promotion({ type: 'FIXED', value: 7 })] }),
      request({
        items: [
          { kind: 'SERVICE', refId: 'svc-corte', quantity: 3 },
          { kind: 'COMBO', refId: 'combo-1' },
        ],
        promotions: [
          promotion({ id: 'p1', type: 'FIXED', value: 5, stackable: true }),
          promotion({ id: 'p2', type: 'PERCENT', value: 12 }),
        ],
      }),
    ];

    for (const cenario of cenarios) {
      const result = priceCart(cenario);
      expect(result.errors).toEqual([]);
      const soma = result.lines.reduce((acc, line) => acc + line.finalPrice, 0);
      expect(Number(soma.toFixed(2))).toBe(result.total);
      expect(Number((result.listTotal - result.discountTotal).toFixed(2))).toBe(result.total);
      assertLinesSumEqualsTotal(result);
    }
  });

  it('não aplica promoção a serviço fora do alvo', () => {
    const result = priceCart(
      request({
        promotions: [promotion({ scope: 'SERVICES', targetIds: ['outro-servico'] })],
      })
    );
    expect(result.discountTotal).toBe(0);
    expect(result.rejectedPromotions[0].reason).toBe(PROMOTION_REJECTION_REASONS.TARGET);
  });

  it('aplica promoção de categoria ao serviço da categoria', () => {
    const result = priceCart(
      request({
        promotions: [promotion({ scope: 'CATEGORIES', targetIds: ['cat-1'] })],
      })
    );
    expect(result.discountTotal).toBe(4);
  });
});
