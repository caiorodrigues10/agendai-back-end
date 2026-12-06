import { describe, expect, it } from "vitest";
import type { BusinessSegment } from "@prisma/client";
import { toCents } from "@/modules/pricingEngine/money";
import { distributeComboShares } from "@/modules/pricingEngine/pricingEngine";
import type { PricedLine } from "@/modules/pricingEngine/types";
import {
  DEMO_OFFER_NAMESPACES,
  buildDemoComboPlans,
  buildDemoPromotionPlans,
  resolveDemoComboFixture,
  resolveDemoPromotionFixtures,
} from "./demoShowcaseOffers";
import { buildServices } from "./demoShowcaseSeed";
import type { DemoShowcaseManifestBusiness } from "./demoShowcaseAssets";

const TODAY = "2026-12-04";
const SHOP_ID = "11111111-5000-4000-8000-000000000001";

function businessFor(segmento: string): DemoShowcaseManifestBusiness {
  return {
    id: `negocio-${segmento.toLowerCase()}`,
    segmento: segmento as DemoShowcaseManifestBusiness["segmento"],
    pasta: "Pasta",
    logo: "logo.png",
    banner: "banner.png",
    confirmar: false,
    extras: [],
  };
}

/** Espelha `upsertDemoBusiness`: catálogo final + id/comissão determinísticos. */
function servicesFor(segmento: string) {
  return buildServices(businessFor(segmento)).map((service, index) => ({
    id: `22222222-5000-4000-8000-${String(index).padStart(12, "0")}`,
    name: service.name,
    price: service.price,
    avgTimeMinutes: service.avgTimeMinutes,
    commissionPercent: 18,
  }));
}

/** Linha do motor montada INDEPENDENTEMENTE do resolver (para comparar). */
function engineLineFor(fixture: ReturnType<typeof resolveDemoComboFixture>, services: ReturnType<typeof servicesFor>) {
  const byName = new Map(services.map(service => [service.name, service]));
  const line: PricedLine = {
    kind: "COMBO",
    refId: fixture.id,
    name: fixture.name,
    quantity: 1,
    unitListPrice: fixture.comboPrice,
    listPrice: fixture.comboPrice,
    discountAmount: 0,
    finalPrice: fixture.comboPrice,
    durationMinutes: 0,
    components: fixture.items.map(item => ({
      serviceId: item.serviceId,
      name: item.serviceName,
      listPrice: byName.get(item.serviceName)!.price,
      durationMinutes: byName.get(item.serviceName)!.avgTimeMinutes,
      commissionPercent: 18,
      discountShare: 0,
      finalPrice: 0,
      commissionPercentApplied: null,
      commissionAmount: null,
    })),
    appliedOffers: [],
    rejectionReasons: [],
  };
  return line;
}

const RESTRICTED_SEGMENT = "LAW_FIRM";

describe("demoShowcaseOffers — planos de combo", () => {
  it("retorna 4 combos para segmentos elegíveis (3 ativos + 1 inativo, 1 com janela)", () => {
    const services = servicesFor("BARBERSHOP");
    const { plans, skipped } = buildDemoComboPlans(
      "BARBERSHOP",
      services.map(service => service.name),
    );

    expect(skipped).toEqual([]);
    expect(plans).toHaveLength(4);
    expect(plans.filter(plan => plan.isActive)).toHaveLength(3);
    expect(plans.filter(plan => !plan.isActive)).toHaveLength(1);
    expect(plans.filter(plan => plan.validFromOffsetDays !== null)).toHaveLength(1);
    expect(plans.map(plan => plan.sortOrder)).toEqual([10, 20, 30, 40]);
  });

  it("não planeja nada quando o segmento é advertisingRestricted (offersPolicy)", () => {
    const services = servicesFor(RESTRICTED_SEGMENT);
    const comboPlans = buildDemoComboPlans(
      RESTRICTED_SEGMENT,
      services.map(service => service.name),
    );
    const promoPlans = buildDemoPromotionPlans({
      segment: RESTRICTED_SEGMENT,
      serviceNames: services.map(service => service.name),
    });

    expect(comboPlans.plans).toEqual([]);
    expect(promoPlans).toEqual([]);
  });

  it("descarta combos cujos serviços não existem no catálogo (visível em skipped)", () => {
    const { plans, skipped } = buildDemoComboPlans("BARBERSHOP", ["Corte", "Barba"]);

    expect(plans.map(plan => plan.key)).toEqual(["combo-1"]);
    expect(skipped).toEqual(["Dia do Cliente", "Degradê + Barba terapia", "Combo Infantil"]);
  });
});

describe("demoShowcaseOffers — resolução de combo (rateio do motor)", () => {
  it("soma das parcelas === comboPrice e comboPrice < soma de tabela", () => {
    const services = servicesFor("NAIL_STUDIO");
    const { plans } = buildDemoComboPlans(
      "NAIL_STUDIO",
      services.map(service => service.name),
    );

    for (const plan of plans) {
      const fixture = resolveDemoComboFixture({ shopId: SHOP_ID, plan, services, today: TODAY });
      const itemsSum = fixture.items.reduce((acc, item) => acc + toCents(item.discountedPrice), 0);
      const listSum = fixture.items.reduce((acc, item) => acc + toCents(item.originalPrice), 0);

      expect(itemsSum).toBe(toCents(fixture.comboPrice));
      expect(toCents(fixture.comboPrice)).toBeLessThan(listSum);
      expect(fixture.items.map(item => item.serviceId)).toEqual(
        plan.serviceNames.map(name => services.find(service => service.name === name)!.id),
      );
    }
  });

  it("parcelas do seed batem com distributeComboShares (função pura do motor)", () => {
    const services = servicesFor("BARBERSHOP");
    const { plans } = buildDemoComboPlans(
      "BARBERSHOP",
      services.map(service => service.name),
    );

    for (const plan of plans) {
      const fixture = resolveDemoComboFixture({ shopId: SHOP_ID, plan, services, today: TODAY });
      const shares = distributeComboShares(engineLineFor(fixture, services));

      expect(fixture.items.map(item => item.discountedPrice)).toEqual(
        shares.map(share => share.finalPrice),
      );
      expect(fixture.items.map(item => item.originalPrice)).toEqual(
        shares.map(share => share.listPrice),
      );
    }
  });

  it("rateio proporcional ao preço de tabela (±1 centavo) e resíduo no mais caro", () => {
    const services = servicesFor("PETSHOP");
    const { plans } = buildDemoComboPlans(
      "PETSHOP",
      services.map(service => service.name),
    );
    const plan = plans.find(candidate => candidate.serviceNames.length === 3)!;
    const fixture = resolveDemoComboFixture({ shopId: SHOP_ID, plan, services, today: TODAY });

    const listSumCents = fixture.items.reduce((acc, item) => acc + toCents(item.originalPrice), 0);
    const comboCents = toCents(fixture.comboPrice);
    const shares = distributeComboShares(engineLineFor(fixture, services));
    const biggest = shares.reduce((best, share) =>
      toCents(share.listPrice) > toCents(best.listPrice) ? share : best,
    );

    for (const item of fixture.items) {
      const expected = Math.round((comboCents * toCents(item.originalPrice)) / listSumCents);
      const diff = Math.abs(toCents(item.discountedPrice) - expected);
      const isBiggest = item.serviceId === biggest.serviceId;
      expect(diff).toBeLessThanOrEqual(isBiggest ? 2 : 1);
    }
  });

  it("gera UUIDs determinísticos no namespace fixture (idempotência)", () => {
    const services = servicesFor("SPA");
    const { plans } = buildDemoComboPlans("SPA", services.map(service => service.name));
    const plan = plans[0];

    const first = resolveDemoComboFixture({ shopId: SHOP_ID, plan, services, today: TODAY });
    const second = resolveDemoComboFixture({ shopId: SHOP_ID, plan, services, today: TODAY });

    expect(first.id).toBe(second.id);
    expect(first.id.startsWith(`${DEMO_OFFER_NAMESPACES.combo}-`)).toBe(true);
    expect(first.items.map(item => item.id)).toEqual(second.items.map(item => item.id));
    expect(first.items[0].id.startsWith(`${DEMO_OFFER_NAMESPACES.comboItem}-`)).toBe(true);
  });

  it("janela de validade do combo cobre a data de hoje", () => {
    const services = servicesFor("BARBERSHOP");
    const { plans } = buildDemoComboPlans(
      "BARBERSHOP",
      services.map(service => service.name),
    );
    const plan = plans.find(candidate => candidate.validFromOffsetDays !== null)!;
    const fixture = resolveDemoComboFixture({ shopId: SHOP_ID, plan, services, today: TODAY });

    expect(fixture.validFrom).not.toBeNull();
    expect(fixture.validUntil).not.toBeNull();
    expect(fixture.validFrom!.getTime()).toBeLessThan(new Date(`${TODAY}T12:00:00Z`).getTime());
    expect(fixture.validUntil!.getTime()).toBeGreaterThan(new Date(`${TODAY}T12:00:00Z`).getTime());
    expect(fixture.discountPercent).toBeNull();
    expect(fixture.durationMinutes).toBeNull();
  });
});

describe("demoShowcaseOffers — promoções", () => {
  it("cobre os 3 estados com state/scope preenchidos e códigos novos", () => {
    const services = servicesFor("MAKEUP_STUDIO");
    const plans = buildDemoPromotionPlans({
      segment: "MAKEUP_STUDIO",
      serviceNames: services.map(service => service.name),
    });

    expect(plans).toHaveLength(3);
    for (const plan of plans) {
      expect(plan.state).toBe("ACTIVE");
      expect(plan.scope).toBeTruthy();
      expect(plan.code).not.toBe("BOASVINDAS10");
      expect(plan.code.length).toBeLessThanOrEqual(30);
    }
    // ativa agora / agendada / expirada
    expect(plans[0].startAtOffsetDays).toBeLessThan(0);
    expect(plans[0].endAtOffsetDays).toBeGreaterThan(0);
    expect(plans[1].startAtOffsetDays).toBeGreaterThan(0);
    expect(plans[2].endAtOffsetDays).toBeLessThan(0);
  });

  it("usedCount === nº de voucher_usages; sem clientes, fica 0", () => {
    const services = servicesFor("BARBERSHOP");
    const combos = buildDemoComboPlans(
      "BARBERSHOP",
      services.map(service => service.name),
    ).plans.map(plan => resolveDemoComboFixture({ shopId: SHOP_ID, plan, services, today: TODAY }));
    const plans = buildDemoPromotionPlans({
      segment: "BARBERSHOP",
      serviceNames: services.map(service => service.name),
    });

    const withClients = resolveDemoPromotionFixtures({
      shopId: SHOP_ID,
      plans,
      services,
      combos,
      clients: [{ id: "c1" }, { id: "c2" }, { id: "c3" }, { id: "c4" }],
      today: TODAY,
    });
    for (const promotion of withClients.promotions) {
      expect(promotion.usedCount).toBe(promotion.usages.length);
      expect(promotion.state).toBe("ACTIVE");
      expect(promotion.scope).not.toBeNull();
    }
    expect(withClients.promotions.find(p => p.key === "promo-ativa")!.usedCount).toBe(3);
    expect(withClients.promotions.find(p => p.key === "promo-agendada")!.usedCount).toBe(0);
    expect(withClients.promotions.find(p => p.key === "promo-expirada")!.usedCount).toBeGreaterThan(0);

    const withoutClients = resolveDemoPromotionFixtures({
      shopId: SHOP_ID,
      plans,
      services,
      combos,
      clients: [],
      today: TODAY,
    });
    for (const promotion of withoutClients.promotions) {
      expect(promotion.usedCount).toBe(0);
      expect(promotion.usages).toEqual([]);
    }
  });

  it("escopo COMBOS mira o combo resolvido; combo ausente é descartado", () => {
    const services = servicesFor("BARBERSHOP");
    const plans = buildDemoPromotionPlans({
      segment: "BARBERSHOP",
      serviceNames: services.map(service => service.name),
    });

    const { promotions } = resolveDemoPromotionFixtures({
      shopId: SHOP_ID,
      plans,
      services,
      combos: [],
      clients: [{ id: "c1" }],
      today: TODAY,
    });
    expect(promotions.map(promotion => promotion.key)).toEqual(["promo-ativa", "promo-expirada"]);

    const combos = buildDemoComboPlans(
      "BARBERSHOP",
      services.map(service => service.name),
    ).plans.map(plan => resolveDemoComboFixture({ shopId: SHOP_ID, plan, services, today: TODAY }));
    const withCombo = resolveDemoPromotionFixtures({
      shopId: SHOP_ID,
      plans,
      services,
      combos,
      clients: [{ id: "c1" }],
      today: TODAY,
    });
    const scoped = withCombo.promotions.find(promotion => promotion.key === "promo-agendada")!;
    expect(scoped.targetIds).toEqual([combos[0].id]);
  });

  it("escopo SERVICES mira os ids dos serviços alvo", () => {
    const services = servicesFor("NUTRITION");
    const plans = buildDemoPromotionPlans({
      segment: "NUTRITION",
      serviceNames: services.map(service => service.name),
    });
    const { promotions } = resolveDemoPromotionFixtures({
      shopId: SHOP_ID,
      plans,
      services,
      combos: [],
      clients: [],
      today: TODAY,
    });
    const expired = promotions.find(promotion => promotion.key === "promo-expirada")!;

    expect(expired.scope).toBe("SERVICES");
    expect(expired.targetIds).toEqual(
      plans
        .find(plan => plan.key === "promo-expirada")!
        .serviceNames.map(name => services.find(service => service.name === name)!.id),
    );
    expect(expired.startAt.getTime()).toBeLessThan(expired.endAt.getTime());
    expect(expired.endAt.getTime()).toBeLessThan(new Date(`${TODAY}T12:00:00Z`).getTime());
  });
});

describe("demoShowcaseOffers — cobertura por segmento", () => {
  const ELIGIBLE_SEGMENTS: BusinessSegment[] = [
    "BARBERSHOP",
    "LASH_BROW_STUDIO",
    "NAIL_STUDIO",
    "MAKEUP_STUDIO",
    "SPA",
    "PETSHOP",
    "PHYSIOTHERAPY",
    "NUTRITION",
    "PSYCHOTHERAPY",
    "CAR_WASH",
    "AUTO_REPAIR",
    "PHOTO_STUDIO",
    "TATTOO_PIERCING",
    "HOME_SERVICES",
  ];

  it.each(ELIGIBLE_SEGMENTS)("%s: ≥2 combos, ≥1 inativo e 3 promoções", segment => {
    const services = servicesFor(segment);
    const names = services.map(service => service.name);
    const { plans, skipped } = buildDemoComboPlans(segment, names);
    const promos = buildDemoPromotionPlans({ segment, serviceNames: names });

    expect(skipped).toEqual([]);
    expect(plans.length).toBeGreaterThanOrEqual(2);
    expect(plans.some(plan => !plan.isActive)).toBe(true);
    expect(promos).toHaveLength(3);
    // Todos os combos resolvem sem exceção (rateio fecha no centavo).
    for (const plan of plans) {
      expect(() => resolveDemoComboFixture({ shopId: SHOP_ID, plan, services, today: TODAY })).not.toThrow();
    }
  });
});
