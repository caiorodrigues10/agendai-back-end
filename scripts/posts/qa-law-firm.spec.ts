/// <reference types="vitest/globals" />
/** Gate geométrico rápido de LAW_FIRM; não renderiza nem abre imagens. */
import { describe, expect, it } from "vitest";
import { buildCatalogCandidate } from "../../src/modules/posts/templates/_design/catalogPlan";
import { resolveDesign } from "../../src/modules/posts/templates/_design/resolve";
import { getSkin } from "../../src/modules/posts/templates/_design/skins";
import type { DesignData } from "../../src/modules/posts/templates/_design/spec";
import { isDesignAllowedForSegment } from "../../src/modules/posts/templates/_design/policy";
import { assessEmptyAreaRatio, contentBoxes, emptyAreaRatio } from "./qa-metrics";
import { MAX_EMPTY_AREA_RATIO_BY_FORMAT } from "./qa-policy";

const FORMATS = ["square", "portrait", "story"] as const;

const FULL_DATA: DesignData = {
  businessName: "Estúdio Horizonte",
  headline: "Uma experiência única para cada pessoa",
  highlight: "experiência",
  tagline: "Atendimento cuidadoso, técnica adequada e um momento só seu.",
  cta: "Reserve seu horário",
  whatsapp: "(11) 99999-0000",
  instagram: "@estudiohorizonte",
  address: "Av. das Arvores, 100 — Centro",
  services: [
    { name: "Consulta inicial", price: 80, icon: "calendar-days" },
    { name: "Sessão personalizada", price: 120, icon: "sparkles" },
    { name: "Avaliação detalhada", price: null, icon: "heart-pulse" },
    { name: "Acompanhamento", price: 95, icon: "clock" },
    { name: "Experiência completa", price: 180, icon: "gift" },
    { name: "Atendimento adicional", price: 60, icon: "map-pin" },
    { name: "Plano essencial", price: 110, icon: "target" },
    { name: "Care", price: 75, icon: "camera" },
  ],
  promo: {
    kind: "percent",
    percent: 15,
    promoLabel: "de desconto",
    promoUnit: "na primeira visita",
  },
  validUntil: "Válido até 30/11",
};

const REALISTIC_DATA: DesignData = {
  ...FULL_DATA,
  headline: "Cuidados pensados para o seu momento",
  services: FULL_DATA.services?.slice(0, 4),
};

describe("gate de área vazia — LAW_FIRM", () => {
  it("mantém os dois perfis dentro dos tetos em todos os designs e formatos", () => {
    const skin = getSkin("LAW_FIRM");
    const designs = buildCatalogCandidate()
      .filter((design) => design.segments.includes("LAW_FIRM"))
      .map((design) => ({ ...design, status: "draft" as const }));
    expect(designs).toHaveLength(14);

    const ticket = designs.find((design) => design.layoutId === "ticket-servicos");
    expect(ticket).toBeDefined();
    expect(
      isDesignAllowedForSegment(ticket!, "LAW_FIRM", { advertisingRestricted: true }),
    ).toBe(false);

    for (const design of designs) {
      for (const profile of ["full", "realistic"] as const) {
        for (const format of FORMATS) {
          const resolved = resolveDesign({
            design,
            skin,
            data: profile === "full" ? FULL_DATA : REALISTIC_DATA,
            overrides:
              profile === "full"
                ? {
                    qr: {
                      data: "https://agendai.app/s/qa-design?source=automated-qa",
                      enabled: true,
                    },
                  }
                : undefined,
            format,
            advertisingRestricted: true,
          });
          const ratio = emptyAreaRatio(contentBoxes(resolved.layers), format);
          const assessment = assessEmptyAreaRatio(ratio, format);
          expect(
            assessment.outcome,
            `${design.key}/${profile}/${format}: ${(ratio * 100).toFixed(4)}%`,
          ).not.toBe("failure");
          expect(ratio).toBeLessThanOrEqual(MAX_EMPTY_AREA_RATIO_BY_FORMAT[format]);
        }
      }
    }
  });
});
