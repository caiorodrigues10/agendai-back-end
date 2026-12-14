import type { Prisma } from "@prisma/client";
import type { BusinessSegment } from "@prisma/client";
import { isAdvertisingRestricted } from "@/shared/segments/advertising";
import { distributeComboShares } from "@/modules/pricingEngine/pricingEngine";
import { fromCents, toCents } from "@/modules/pricingEngine/money";
import type { PricedLine } from "@/modules/pricingEngine/types";
import type { DemoShowcaseManifestBusiness } from "./demoShowcaseAssets";
import {
  addDaysToCivilDate,
  civilDateMinutesToUtc,
  civilDateToUtcDate,
  demoShowcaseUuid,
  saoPauloCivilDate,
} from "./demoShowcaseHelpers";

type Tx = Prisma.TransactionClient;

/**
 * Combos e promoções do showcase de demonstração.
 *
 * Regras:
 *  - **nada de rateio reimplementado**: as parcelas de cada combo vêm de
 *    `distributeComboShares` (`@/modules/pricingEngine/pricingEngine`), a
 *    MESMA função pura usada pelo motor de preço da aplicação;
 *  - combos/promoções só existem nos segmentos em que `offersPolicy` libera
 *    (`isAdvertisingRestricted` é a fonte da verdade — nada de `if (segment …)`);
 *  - UUIDs determinísticos (prefixo `d1a0b0xx-`) → idempotente;
 *  - promoções novas SEMPRE com `state` preenchido (`ACTIVE`) e `scope`
 *    preenchido — nunca a linha legada `null`;
 *  - `usedCount > 0` **somente** quando há `voucher_usages` correspondentes;
 *  - nada é apagado: apenas `upsert` das linhas do fixture (o voucher legado
 *    `BOASVINDAS10` criado pela densidade permanece intacto).
 *
 * Puro no planejamento (`buildDemoComboPlans` / `buildDemoPromotionPlans` /
 * `resolveDemo*`), com I/O só em `seedDemoShowcaseOffers`.
 */

// ─── Namespaces de UUID (fixture) ────────────────────────────────────────────

export const DEMO_OFFER_NAMESPACES = {
  combo: "d1a0b026",
  comboItem: "d1a0b027",
  promotion: "d1a0b028",
  promotionUsage: "d1a0b029",
} as const;

// ─── Tipos ───────────────────────────────────────────────────────────────────

export interface DemoShowcaseServiceFixture {
  id: string;
  name: string;
  price: number;
  avgTimeMinutes: number;
  commissionPercent: number;
}

/** Plano de um combo — só intenções; preços são resolvidos depois. */
export interface DemoComboPlan {
  /** Chave interna estável dentro do negócio (ex.: `combo-2`). */
  key: string;
  name: string;
  description: string;
  /** Desconto desajustado (%) usado SOMENTE para chegar ao `comboPrice`. */
  discountPercent: number;
  /** Nomes de serviços que precisam existir no catálogo do negócio. */
  serviceNames: string[];
  sortOrder: number;
  isActive: boolean;
  /** Offset em dias (data civil) para o início da validade; null = sem janela. */
  validFromOffsetDays: number | null;
  /** Offset em dias (data civil) para o fim da validade; null = sem janela. */
  validUntilOffsetDays: number | null;
}

export interface DemoComboItemFixture {
  id: string;
  serviceId: string;
  serviceName: string;
  sortOrder: number;
  /** Preço de tabela do serviço (`combo_items.originalPrice`). */
  originalPrice: number;
  /** Parcela do `comboPrice` (`combo_items.discountedPrice`). */
  discountedPrice: number;
}

/** Combo pronto para gravação, com os preços já rateados pelo motor. */
export interface DemoComboFixture {
  id: string;
  key: string;
  name: string;
  description: string;
  comboPrice: number;
  isActive: boolean;
  sortOrder: number;
  validFrom: Date | null;
  validUntil: Date | null;
  /** `null` = preço fixo (`comboPrice`); o desconto fica implícito nos itens. */
  discountPercent: null;
  /** `null` = duração calculada como soma das durações dos serviços. */
  durationMinutes: null;
  items: DemoComboItemFixture[];
}

/** Plano de uma promoção — alvos por nome/chave, resolvidos depois. */
export interface DemoPromotionPlan {
  key: string;
  name: string;
  description: string;
  code: string;
  type: "PERCENT" | "FIXED";
  value: number;
  scope: "SERVICES" | "CATEGORIES" | "COMBOS" | "ALL";
  /** Nomes de serviços alvo (quando `scope === "SERVICES"`). */
  serviceNames: string[];
  /** Chave do combo alvo (quando `scope === "COMBOS"`). */
  comboKey: string | null;
  state: "DRAFT" | "ACTIVE" | "PAUSED";
  startAtOffsetDays: number;
  endAtOffsetDays: number;
  maxUses: number;
  perClientLimit: number;
  minPurchase: number | null;
  stackable: boolean;
  firstAppointmentOnly: boolean;
  weekdays: number[];
  /** Nº de `voucher_usages` a criar. `0` ⇒ `usedCount` fica 0. */
  usageCount: number;
  /** Offset em dias de cada uso, relativo a `today`. */
  usageDayOffsets: number[];
}

export interface DemoPromotionUsageFixture {
  id: string;
  voucherId: string;
  clientId: string;
  discountAmount: number;
  usedAt: Date;
}

export interface DemoPromotionFixture {
  id: string;
  key: string;
  name: string;
  description: string;
  code: string;
  type: "PERCENT" | "FIXED";
  value: number;
  scope: "SERVICES" | "CATEGORIES" | "COMBOS" | "ALL";
  targetIds: string[];
  state: "DRAFT" | "ACTIVE" | "PAUSED";
  startAt: Date;
  endAt: Date;
  maxUses: number;
  perClientLimit: number;
  minPurchase: number | null;
  stackable: boolean;
  firstAppointmentOnly: boolean;
  weekdays: number[];
  /** SEMPRE igual ao nº de `voucher_usages` gerados. */
  usedCount: number;
  usages: DemoPromotionUsageFixture[];
}

export interface DemoOfferFixture {
  combos: DemoComboFixture[];
  promotions: DemoPromotionFixture[];
  /** Chaves de combo descartadas por falta de serviço no catálogo. */
  skippedComboKeys: string[];
}

export interface DemoShowcaseOffersSummary {
  comboCount: number;
  comboItemCount: number;
  promotionCount: number;
  promotionUsageCount: number;
  skippedComboKeys: string[];
}

// ─── Catálogo de combos por segmento ─────────────────────────────────────────

interface DemoComboSeed {
  name: string;
  description: string;
  discountPercent: number;
  serviceNames: string[];
  isActive?: boolean;
  /** Recebe janela de validade contendo hoje (exercita a UI de validade). */
  withWindow?: boolean;
}

/**
 * Combos realistas por segmento — só nomes que existem no catálogo final do
 * negócio (`SEGMENT_CONFIGS` + `ADDITIONAL_DEMO_SERVICES`, cap de 8).
 *
 * Cada entrada tem 4 combos: 3 ativos + 1 inativo (`isActive: false`) para
 * exercitar a listagem do painel; um deles com janela de validade ativa.
 */
const DEMO_COMBO_CATALOG: Partial<Record<BusinessSegment, DemoComboSeed[]>> = {
  BARBERSHOP: [
    { name: "Corte + Barba", description: "O clássico da casa com desconto.", discountPercent: 12, serviceNames: ["Corte", "Barba"] },
    { name: "Dia do Cliente", description: "Corte, barba e sobrancelha no mesmo horário.", discountPercent: 14, serviceNames: ["Corte", "Barba", "Sobrancelha"] },
    { name: "Degradê + Barba terapia", description: "Acabamento completo com toalha quente.", discountPercent: 10, serviceNames: ["Corte degradê", "Barba terapia"], withWindow: true },
    { name: "Combo Infantil", description: "Corte infantil com acabamento de sobrancelha.", discountPercent: 15, serviceNames: ["Corte infantil", "Sobrancelha"], isActive: false },
  ],
  LASH_BROW_STUDIO: [
    { name: "Design + Henna", description: "Sobrancelha desenhada com preenchimento de henna.", discountPercent: 12, serviceNames: ["Design de sobrancelha", "Henna de sobrancelha"] },
    { name: "Cílios Completo", description: "Extensão com reforço na manutenção seguinte.", discountPercent: 10, serviceNames: ["Extensão de cílios", "Reforço de cílios"] },
    { name: "Sobrancelha + Linha", description: "Design com linha e henna para o fechamento.", discountPercent: 12, serviceNames: ["Design de sobrancelha", "Design com linha"], withWindow: true },
    { name: "Laminação + Reforço", description: "Laminação de cílios com reforço incluso.", discountPercent: 12, serviceNames: ["Laminação de cílios", "Reforço de cílios"], isActive: false },
  ],
  NAIL_STUDIO: [
    { name: "Mão + Pé", description: "Manicure e pedicure no mesmo atendimento.", discountPercent: 12, serviceNames: ["Manicure", "Pedicure"] },
    { name: "Alongamento + Nail Art", description: "Alongamento em fibra com decoração.", discountPercent: 10, serviceNames: ["Alongamento em fibra", "Nail art"] },
    { name: "Gel + Remoção", description: "Esmaltação em gel com remoção do esmalte antigo.", discountPercent: 12, serviceNames: ["Esmaltação em gel", "Remoção"], withWindow: true },
    { name: "Dia da Noiva", description: "Alongamento em gel com hidratação das mãos.", discountPercent: 12, serviceNames: ["Alongamento em gel", "Manicure"], isActive: false },
  ],
  MAKEUP_STUDIO: [
    { name: "Maquiagem + Penteado", description: "Maquiagem social com penteado combinando.", discountPercent: 12, serviceNames: ["Maquiagem social", "Penteado"] },
    { name: "Noiva Completa", description: "Maquiagem de noiva com penteado social.", discountPercent: 12, serviceNames: ["Maquiagem noiva", "Penteado social"] },
    { name: "Pré-evento", description: "Maquiagem para evento com penteado social.", discountPercent: 10, serviceNames: ["Maquiagem para evento", "Penteado social"], withWindow: true },
    { name: "Prova + Maquiagem", description: "Prova de maquiagem somada à do grande dia.", discountPercent: 12, serviceNames: ["Prova de maquiagem", "Maquiagem social"], isActive: false },
  ],
  SPA: [
    { name: "Relax + Pés", description: "Massagem relaxante com reflexologia podal.", discountPercent: 12, serviceNames: ["Massagem relaxante", "Reflexologia podal"] },
    { name: "Ritual Sereno", description: "Ritual de relaxamento com banho aromático.", discountPercent: 10, serviceNames: ["Ritual de relaxamento", "Banho aromático"] },
    { name: "Pedras + Desportiva", description: "Pedras quentes com massagem desportiva.", discountPercent: 12, serviceNames: ["Massagem com pedras quentes", "Massagem desportiva"], withWindow: true },
    { name: "Banho + Reflexologia", description: "Banho aromático com reflexologia podal.", discountPercent: 12, serviceNames: ["Banho aromático", "Reflexologia podal"], isActive: false },
  ],
  PETSHOP: [
    { name: "Banho + Tosa", description: "Banho e tosa completa com desconto.", discountPercent: 12, serviceNames: ["Banho", "Tosa completa"] },
    { name: "Banho + Higienização", description: "Banho com tosa higiênica do pet.", discountPercent: 12, serviceNames: ["Banho", "Tosa higiênica"] },
    { name: "Beleza Total", description: "Banho, tosa completa e hidratação de pelagem.", discountPercent: 10, serviceNames: ["Banho", "Tosa completa", "Hidratação de pelagem"], withWindow: true },
    { name: "Patinhas Limpinhas", description: "Banho com corte de unhas e limpeza de ouvidos.", discountPercent: 15, serviceNames: ["Banho", "Corte de unhas", "Limpeza de ouvidos"], isActive: false },
  ],
  PHYSIOTHERAPY: [
    { name: "Avaliação + Sessão", description: "Avaliação inicial com a primeira sessão.", discountPercent: 12, serviceNames: ["Avaliação inicial", "Sessão de fisioterapia"] },
    { name: "Terapia + Reeducação", description: "Terapia manual somada à reeducação postural.", discountPercent: 12, serviceNames: ["Terapia manual", "Reeducação postural"] },
    { name: "Quiro + Fisio", description: "Quiropraxia e fisioterapia no mesmo plano.", discountPercent: 10, serviceNames: ["Sessão de quiropraxia", "Sessão de fisioterapia"], withWindow: true },
    { name: "Avaliação Postural + Manual", description: "Avaliação postural com terapia manual.", discountPercent: 12, serviceNames: ["Avaliação postural", "Terapia manual"], isActive: false },
  ],
  NUTRITION: [
    { name: "Consulta + Plano", description: "Consulta de nutrição com plano alimentar.", discountPercent: 12, serviceNames: ["Consulta de nutrição", "Plano alimentar"] },
    { name: "Primeira Consulta", description: "Consulta inicial com avaliação antropométrica.", discountPercent: 12, serviceNames: ["Consulta de nutrição", "Avaliação antropométrica"] },
    { name: "Acompanhamento", description: "Consulta de retorno com reavaliação.", discountPercent: 10, serviceNames: ["Consulta de retorno", "Reavaliação"], withWindow: true },
    { name: "Online + Plano", description: "Consulta online com plano alimentar.", discountPercent: 12, serviceNames: ["Consulta online", "Plano alimentar"], isActive: false },
  ],
  PSYCHOTHERAPY: [
    { name: "Avaliação + Sessão", description: "Avaliação inicial com a primeira sessão.", discountPercent: 12, serviceNames: ["Avaliação inicial", "Sessão de terapia"] },
    { name: "Casal + Acompanhamento", description: "Terapia de casal com acompanhamento mensal.", discountPercent: 12, serviceNames: ["Terapia de casal", "Acompanhamento mensal"] },
    { name: "Online + Terapia", description: "Sessão online somada à sessão presencial.", discountPercent: 10, serviceNames: ["Sessão online", "Sessão de terapia"], withWindow: true },
    { name: "Orientação + Acompanhamento", description: "Orientação breve com acompanhamento mensal.", discountPercent: 12, serviceNames: ["Orientação breve", "Acompanhamento mensal"], isActive: false },
  ],
  CAR_WASH: [
    { name: "Lavagem + Enceramento", description: "Lavagem completa com enceramento.", discountPercent: 12, serviceNames: ["Lavagem completa", "Enceramento"] },
    { name: "Externa + Interna", description: "Lavagem externa com higienização interna.", discountPercent: 12, serviceNames: ["Lavagem externa", "Higienização interna"] },
    { name: "Polimento + Impermeabilização", description: "Polimento com impermeabilização da pintura.", discountPercent: 10, serviceNames: ["Polimento", "Impermeabilização"], withWindow: true },
    { name: "Simples + Externa", description: "Lavagem simples somada à externa.", discountPercent: 12, serviceNames: ["Lavagem simples", "Lavagem externa"], isActive: false },
  ],
  AUTO_REPAIR: [
    { name: "Óleo + Revisão", description: "Troca de óleo com revisão periódica.", discountPercent: 12, serviceNames: ["Troca de óleo", "Revisão periódica"] },
    { name: "Alinhamento + Suspensão", description: "Alinhamento e balanceamento com check de suspensão.", discountPercent: 10, serviceNames: ["Alinhamento e balanceamento", "Suspensão"] },
    { name: "Freios + Diagnóstico", description: "Revisão de freios com diagnóstico eletrônico.", discountPercent: 12, serviceNames: ["Freios", "Diagnóstico eletrônico"], withWindow: true },
    { name: "Pastilhas + Freios", description: "Troca de pastilhas com ajuste de freios.", discountPercent: 12, serviceNames: ["Troca de pastilhas", "Freios"], isActive: false },
  ],
  PHOTO_STUDIO: [
    { name: "Ensaio + Tratamento", description: "Ensaio fotográfico com tratamento das imagens.", discountPercent: 12, serviceNames: ["Ensaio fotográfico", "Tratamento de imagem"] },
    { name: "Retrato + Tratamento", description: "Retrato profissional com retoque de imagem.", discountPercent: 12, serviceNames: ["Retrato profissional", "Tratamento de imagem"] },
    { name: "Cobertura + Tratamento", description: "Cobertura de evento com seleção tratada.", discountPercent: 10, serviceNames: ["Cobertura de evento", "Tratamento de imagem"], withWindow: true },
    { name: "Ensaio Externo + Retrato", description: "Ensaio externo com retrato de estúdio.", discountPercent: 12, serviceNames: ["Ensaio externo", "Retrato profissional"], isActive: false },
  ],
  TATTOO_PIERCING: [
    { name: "Prova + Tatuagem", description: "Prova do desenho com a peça pequena.", discountPercent: 12, serviceNames: ["Prova de desenho", "Pequena tatuagem"] },
    { name: "Tatuagem + Prova", description: "Sessão de tatuagem com prova do desenho.", discountPercent: 12, serviceNames: ["Sessão de tatuagem", "Prova de desenho"] },
    { name: "Piercing com troca inclusa", description: "Aplicação do piercing com a primeira troca.", discountPercent: 10, serviceNames: ["Aplicação de piercing", "Troca de piercing"], withWindow: true },
    { name: "Dia da Arte", description: "Pequena tatuagem com cuidado de pele.", discountPercent: 12, serviceNames: ["Pequena tatuagem", "Rejuvenescimento"], isActive: false },
  ],
  HOME_SERVICES: [
    { name: "Limpeza + Organização", description: "Limpeza profunda com organização de ambientes.", discountPercent: 12, serviceNames: ["Limpeza profunda", "Organização de ambientes"] },
    { name: "Diária + Visita técnica", description: "Diária de limpeza com visita técnica de conferência.", discountPercent: 12, serviceNames: ["Diária de limpeza", "Visita técnica"] },
    { name: "Casa completa", description: "Diária, limpeza profunda e consultoria de organização.", discountPercent: 10, serviceNames: ["Diária de limpeza", "Limpeza profunda", "Consultoria de organização"], withWindow: true },
    { name: "Manutenção + Visita", description: "Manutenção residencial com visita técnica.", discountPercent: 12, serviceNames: ["Manutenção residencial", "Visita técnica"], isActive: false },
  ],
};

/**
 * Combos planejados para o segmento.
 *
 * - Retorna `{ plans: [] }` quando o segmento é `advertisingRestricted`
 *   (ofertas indisponíveis — `offersPolicy` é a fonte da verdade);
 * - seeds cujos serviços não existem no catálogo caem em `skipped`
 *   (catálogo do segmento mudou ⇒ visível no relatório, sem quebrar o seed).
 */
export function buildDemoComboPlans(
  segment: BusinessSegment,
  serviceNames: ReadonlyArray<string>,
): { plans: DemoComboPlan[]; skipped: string[] } {
  if (isAdvertisingRestricted(segment)) return { plans: [], skipped: [] };
  const available = new Set(serviceNames);
  const seeds = DEMO_COMBO_CATALOG[segment] ?? [];
  const plans: DemoComboPlan[] = [];
  const skipped: string[] = [];
  seeds.forEach((seed, index) => {
    if (!seed.serviceNames.every(name => available.has(name))) {
      skipped.push(seed.name);
      return;
    }
    plans.push({
      key: `combo-${index + 1}`,
      name: seed.name,
      description: seed.description,
      discountPercent: seed.discountPercent,
      serviceNames: [...seed.serviceNames],
      sortOrder: (index + 1) * 10,
      isActive: seed.isActive !== false,
      validFromOffsetDays: seed.withWindow ? -30 : null,
      validUntilOffsetDays: seed.withWindow ? 45 : null,
    });
  });
  return { plans, skipped };
}

/**
 * Resolve um plano de combo em linhas prontas para gravação.
 *
 * O rateio **não** é reimplementado aqui: as parcelas saem de
 * `distributeComboShares` (função pura do motor de preço da aplicação).
 */
export function resolveDemoComboFixture(input: {
  shopId: string;
  plan: DemoComboPlan;
  services: ReadonlyArray<DemoShowcaseServiceFixture>;
  today: string;
}): DemoComboFixture {
  const { shopId, plan, services, today } = input;
  const byName = new Map(services.map(service => [service.name, service]));
  const picked = plan.serviceNames.map(name => {
    const service = byName.get(name);
    if (!service) {
      throw new Error(`Serviço "${name}" ausente do catálogo ao montar o combo "${plan.name}"`);
    }
    return service;
  });

  const comboId = demoShowcaseUuid(
    DEMO_OFFER_NAMESPACES.combo,
    `demo-showcase:${shopId}:${plan.key}`,
  );
  const totalListCents = picked.reduce((acc, service) => acc + toCents(service.price), 0);
  const comboCents = Math.round((totalListCents * (100 - plan.discountPercent)) / 100);
  if (comboCents <= 0 || comboCents >= totalListCents) {
    throw new Error(
      `Preço do combo "${plan.name}" inválido: ${comboCents} centavos sobre ${totalListCents}`,
    );
  }

  // ── Rateio: função pura do motor de preço (nada reimplementado) ──────────
  const line: PricedLine = {
    kind: "COMBO",
    refId: comboId,
    name: plan.name,
    quantity: 1,
    unitListPrice: fromCents(totalListCents),
    listPrice: fromCents(totalListCents),
    discountAmount: fromCents(totalListCents - comboCents),
    finalPrice: fromCents(comboCents),
    durationMinutes: picked.reduce((acc, service) => acc + service.avgTimeMinutes, 0),
    components: picked.map(service => ({
      serviceId: service.id,
      name: service.name,
      listPrice: service.price,
      durationMinutes: service.avgTimeMinutes,
      commissionPercent: service.commissionPercent,
      discountShare: 0,
      finalPrice: 0,
      commissionPercentApplied: null,
      commissionAmount: null,
    })),
    appliedOffers: [],
    rejectionReasons: [],
  };
  const shares = distributeComboShares(line);

  const items: DemoComboItemFixture[] = shares.map((component, index) => ({
    id: demoShowcaseUuid(
      DEMO_OFFER_NAMESPACES.comboItem,
      `demo-showcase:${shopId}:${plan.key}:${index}`,
    ),
    serviceId: component.serviceId,
    serviceName: component.name,
    sortOrder: (index + 1) * 10,
    originalPrice: component.listPrice,
    discountedPrice: component.finalPrice,
  }));

  const itemsSumCents = items.reduce((acc, item) => acc + toCents(item.discountedPrice), 0);
  if (itemsSumCents !== comboCents) {
    throw new Error(
      `Rateio do combo "${plan.name}" não fecha: ${itemsSumCents} ≠ ${comboCents} centavos`,
    );
  }

  return {
    id: comboId,
    key: plan.key,
    name: plan.name,
    description: plan.description,
    comboPrice: fromCents(comboCents),
    isActive: plan.isActive,
    sortOrder: plan.sortOrder,
    validFrom:
      plan.validFromOffsetDays === null
        ? null
        : civilDateToUtcDate(addDaysToCivilDate(today, plan.validFromOffsetDays)),
    validUntil:
      plan.validUntilOffsetDays === null
        ? null
        : civilDateToUtcDate(addDaysToCivilDate(today, plan.validUntilOffsetDays)),
    discountPercent: null,
    durationMinutes: null,
    items,
  };
}

// ─── Promoções ───────────────────────────────────────────────────────────────

/**
 * Promoções planejadas — 3 estados cobertos por negócio:
 * ativa agora, agendada (início futuro) e expirada (fim no passado).
 *
 * Códigos novos, sempre distintos de `BOASVINDAS10` (legado da densidade,
 * único por `(barbershopId, code)`).
 */
export function buildDemoPromotionPlans(input: {
  segment: BusinessSegment;
  serviceNames: ReadonlyArray<string>;
}): DemoPromotionPlan[] {
  const { segment, serviceNames } = input;
  if (isAdvertisingRestricted(segment)) return [];
  if (serviceNames.length < 2) return [];

  return [
    {
      key: "promo-ativa",
      name: "Semana do Cliente",
      description: "20% de desconto em qualquer serviço da semana.",
      code: "CLIENTE20",
      type: "PERCENT",
      value: 20,
      scope: "ALL",
      serviceNames: [],
      comboKey: null,
      state: "ACTIVE",
      startAtOffsetDays: -12,
      endAtOffsetDays: 35,
      maxUses: 80,
      perClientLimit: 1,
      minPurchase: null,
      stackable: false,
      firstAppointmentOnly: false,
      weekdays: [],
      usageCount: 3,
      usageDayOffsets: [-1, -3, -6],
    },
    {
      key: "promo-agendada",
      name: "Próximo mês com desconto",
      description: "R$ 25 de desconto em combos, de segunda a sexta.",
      code: "PROXIMOMES25",
      type: "FIXED",
      value: 25,
      scope: "COMBOS",
      serviceNames: [],
      comboKey: "combo-1",
      state: "ACTIVE",
      startAtOffsetDays: 14,
      endAtOffsetDays: 44,
      maxUses: 60,
      perClientLimit: 1,
      minPurchase: 120,
      stackable: true,
      firstAppointmentOnly: false,
      weekdays: [1, 2, 3, 4, 5],
      usageCount: 0,
      usageDayOffsets: [],
    },
    {
      key: "promo-expirada",
      name: "Liquidação de estreia",
      description: "10% de desconto na estreia do novo espaço.",
      code: "ESTREIA10",
      type: "PERCENT",
      value: 10,
      scope: "SERVICES",
      serviceNames: serviceNames.slice(0, 2),
      comboKey: null,
      state: "ACTIVE",
      startAtOffsetDays: -70,
      endAtOffsetDays: -40,
      maxUses: 100,
      perClientLimit: 1,
      minPurchase: null,
      stackable: false,
      firstAppointmentOnly: true,
      weekdays: [],
      usageCount: 5,
      usageDayOffsets: [-45, -50, -55, -60, -65],
    },
  ];
}

/**
 * Resolve os planos em linhas prontas para gravação.
 *
 * `usedCount` é SEMPRE igual ao número de `voucher_usages` gerados — promoção
 * sem histórico (ou sem clientes) fica com 0.
 *
 * Quando o escopo é `COMBOS` e o combo alvo não existe, o plano é descartado
 * (aparece em `skippedComboKeys` do resumo do chamador).
 */
export function resolveDemoPromotionFixtures(input: {
  shopId: string;
  plans: ReadonlyArray<DemoPromotionPlan>;
  services: ReadonlyArray<DemoShowcaseServiceFixture>;
  combos: ReadonlyArray<DemoComboFixture>;
  clients: ReadonlyArray<{ id: string }>;
  today: string;
}): { promotions: DemoPromotionFixture[]; skippedKeys: string[] } {
  const { shopId, plans, services, combos, clients, today } = input;
  const serviceByName = new Map(services.map(service => [service.name, service]));
  const promotions: DemoPromotionFixture[] = [];
  const skippedKeys: string[] = [];

  for (const plan of plans) {
    let targetIds: string[] = [];
    if (plan.scope === "SERVICES") {
      for (const name of plan.serviceNames) {
        const service = serviceByName.get(name);
        if (!service) {
          throw new Error(`Serviço "${name}" ausente ao mirar a promoção "${plan.name}"`);
        }
        targetIds.push(service.id);
      }
    } else if (plan.scope === "COMBOS") {
      const combo = combos.find(item => item.key === plan.comboKey);
      if (!combo) {
        skippedKeys.push(plan.key);
        continue;
      }
      targetIds = [combo.id];
    }

    const voucherId = demoShowcaseUuid(
      DEMO_OFFER_NAMESPACES.promotion,
      `demo-showcase:${shopId}:${plan.key}`,
    );

    // Usos: clientes distintos, sempre dentro da janela da promoção.
    const usages: DemoPromotionUsageFixture[] = [];
    const usedClients = new Set<string>();
    const listPriceBase = services[0]?.price ?? 0;
    for (let index = 0; index < plan.usageCount; index += 1) {
      if (clients.length === 0) break;
      const client = clients[(index * 3 + 1) % clients.length];
      if (usedClients.has(client.id)) continue;
      usedClients.add(client.id);
      const discountAmount =
        plan.type === "PERCENT" ? Math.round(listPriceBase * plan.value) / 100 : plan.value;
      usages.push({
        id: demoShowcaseUuid(
          DEMO_OFFER_NAMESPACES.promotionUsage,
          `demo-showcase:${shopId}:${plan.key}:${index}`,
        ),
        voucherId,
        clientId: client.id,
        discountAmount,
        usedAt: civilDateMinutesToUtc(
          addDaysToCivilDate(today, plan.usageDayOffsets[index] ?? 0),
          14 * 60,
        ),
      });
    }

    promotions.push({
      id: voucherId,
      key: plan.key,
      name: plan.name,
      description: plan.description,
      code: plan.code,
      type: plan.type,
      value: plan.value,
      scope: plan.scope,
      targetIds,
      state: plan.state,
      startAt: civilDateToUtcDate(addDaysToCivilDate(today, plan.startAtOffsetDays)),
      endAt: civilDateToUtcDate(addDaysToCivilDate(today, plan.endAtOffsetDays)),
      maxUses: plan.maxUses,
      perClientLimit: plan.perClientLimit,
      minPurchase: plan.minPurchase,
      stackable: plan.stackable,
      firstAppointmentOnly: plan.firstAppointmentOnly,
      weekdays: plan.weekdays,
      usedCount: usages.length,
      usages,
    });
  }

  return { promotions, skippedKeys };
}

// ─── Gravação (I/O) ──────────────────────────────────────────────────────────

/**
 * Grava combos, itens e promoções de um negócio dentro da transação do seed.
 *
 * Idempotente: UUIDs fixos + `upsert`. Nada é apagado — em particular o
 * voucher legado `BOASVINDAS10` (criado por `seedDemoShowcaseDensity`) nunca
 * é tocado. `voucher_usages` são históricos e recebem `update: {}`
 * (reexecução não reescreve um uso já gravado), mesmo critério da densidade.
 */
export async function seedDemoShowcaseOffers(
  tx: Tx,
  input: {
    business: DemoShowcaseManifestBusiness;
    shopId: string;
    ownerId: string;
    services: ReadonlyArray<DemoShowcaseServiceFixture>;
    now?: Date;
  },
): Promise<DemoShowcaseOffersSummary> {
  const { business, shopId, ownerId, services } = input;
  const today = saoPauloCivilDate(input.now ?? new Date());
  const summary: DemoShowcaseOffersSummary = {
    comboCount: 0,
    comboItemCount: 0,
    promotionCount: 0,
    promotionUsageCount: 0,
    skippedComboKeys: [],
  };
  if (services.length === 0) return summary;

  const serviceNames = services.map(service => service.name);
  const { plans, skipped } = buildDemoComboPlans(business.segmento, serviceNames);
  summary.skippedComboKeys = [...skipped];
  const combos = plans.map(plan => resolveDemoComboFixture({ shopId, plan, services, today }));

  if (!isAdvertisingRestricted(business.segmento) && combos.length < 2) {
    throw new Error(
      `Menos de 2 combos resolvíveis para ${business.id} ` +
        `(${combos.length} de ${plans.length}; catálogo do segmento mudou?)`,
    );
  }

  // Contexto RLS por tenant: toda escrita abaixo é sob este barbershopId.
  await tx.$executeRaw`SELECT set_config('app.current_barbershop_id', ${shopId}, TRUE)`;

  // ── Combos ────────────────────────────────────────────────────────────────
  for (const combo of combos) {
    const data = {
      barbershopId: shopId,
      name: combo.name,
      description: combo.description,
      comboPrice: combo.comboPrice,
      discountPercent: combo.discountPercent,
      validFrom: combo.validFrom,
      validUntil: combo.validUntil,
      durationMinutes: combo.durationMinutes,
      isActive: combo.isActive,
      sortOrder: combo.sortOrder,
      eligibleProfessionalIds: [] as string[],
      deletedAt: null as Date | null,
      createdById: ownerId,
      updatedById: ownerId,
    };
    await tx.serviceCombo.upsert({
      where: { id: combo.id },
      create: { id: combo.id, ...data },
      update: data,
    });

    for (const item of combo.items) {
      const itemData = {
        comboId: combo.id,
        serviceId: item.serviceId,
        variationId: null as string | null,
        sortOrder: item.sortOrder,
        originalPrice: item.originalPrice,
        discountedPrice: item.discountedPrice,
      };
      await tx.comboItem.upsert({
        where: { id: item.id },
        create: { id: item.id, ...itemData },
        update: itemData,
      });
      summary.comboItemCount += 1;
    }
    summary.comboCount += 1;
  }

  // ── Promoções ──────────────────────────────────────────────────────────────
  if (isAdvertisingRestricted(business.segmento)) return summary;

  const promoPlans = buildDemoPromotionPlans({ segment: business.segmento, serviceNames });
  if (promoPlans.length === 0) return summary;

  const clients = await tx.salonClient.findMany({
    where: { barbershopId: shopId },
    orderBy: { id: "asc" },
    select: { id: true },
  });
  const { promotions } = resolveDemoPromotionFixtures({
    shopId,
    plans: promoPlans,
    services,
    combos,
    clients,
    today,
  });

  for (const promotion of promotions) {
    const data = {
      barbershopId: shopId,
      code: promotion.code,
      name: promotion.name,
      description: promotion.description,
      type: promotion.type,
      value: promotion.value,
      minPurchase: promotion.minPurchase,
      maxUses: promotion.maxUses,
      usedCount: promotion.usedCount,
      perClientLimit: promotion.perClientLimit,
      startAt: promotion.startAt,
      endAt: promotion.endAt,
      isActive: true,
      scope: promotion.scope,
      targetIds: promotion.targetIds,
      stackable: promotion.stackable,
      state: promotion.state,
      weekdays: promotion.weekdays,
      startMinutes: null as number | null,
      endMinutes: null as number | null,
      firstAppointmentOnly: promotion.firstAppointmentOnly,
      professionalIds: [] as string[],
      deletedAt: null as Date | null,
      createdById: ownerId,
      updatedById: ownerId,
    };
    await tx.voucher.upsert({
      where: { id: promotion.id },
      create: { id: promotion.id, ...data },
      update: data,
    });
    summary.promotionCount += 1;

    for (const usage of promotion.usages) {
      // Histórico: nunca reescrito por uma nova execução (mesmo critério do
      // voucher legado em demoShowcaseDensity).
      await tx.voucherUsage.upsert({
        where: { id: usage.id },
        create: {
          id: usage.id,
          voucherId: usage.voucherId,
          clientId: usage.clientId,
          appointmentId: null as string | null,
          discountAmount: usage.discountAmount,
          usedAt: usage.usedAt,
          cancelledAt: null as Date | null,
        },
        update: {},
      });
      summary.promotionUsageCount += 1;
    }
  }

  return summary;
}
