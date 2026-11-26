/// <reference types="vitest/globals" />
import { describe, expect, it } from "vitest";
import {
  EMPTY_AREA_PROFILE,
  EMPTY_AREA_PROFILE_IDS,
  EMPTY_AREA_WARNING_SLACK_PERCENTAGE_POINTS,
  evaluateCatalogQa,
  EXPECTED_RENDER_COUNT,
  FULL_EMPTY_AREA_PROFILE,
  FULL_RESTRICTED_EMPTY_AREA_PROFILE,
  MAX_ART_BYTES,
  MAX_EMPTY_AREA_RATIO_BY_FORMAT,
  MIN_SAME_SEGMENT_FORMAT_HAMMING,
  QA_REPORT_VERSION,
  REFERENCE_EMPTY_AREA_MAX_BY_PROFILE,
  RESTRICTED_EMPTY_AREA_PROFILE,
} from "./qa-policy";
import {
  STOCK_MOSAIC_LUMINANCE_THRESHOLD,
  STOCK_MOSAIC_MAX_NEIGHBOR_RATIO,
} from "./stock-assets";

function validReport(overrides: Record<string, unknown> = {}) {
  return {
    qaVersion: QA_REPORT_VERSION,
    scope: "ALL",
    expectedRenders: EXPECTED_RENDER_COUNT,
    renders: EXPECTED_RENDER_COUNT,
    expectedRealisticRenders: EXPECTED_RENDER_COUNT,
    realisticRenders: EXPECTED_RENDER_COUNT,
    minRequiredDHashHamming: MIN_SAME_SEGMENT_FORMAT_HAMMING,
    minDHashHammingWithinSegmentAndFormat: MIN_SAME_SEGMENT_FORMAT_HAMMING,
    realisticMinDHashHammingWithinSegmentAndFormat: MIN_SAME_SEGMENT_FORMAT_HAMMING,
    uniqueSha256: EXPECTED_RENDER_COUNT,
    realisticUniqueSha256: EXPECTED_RENDER_COUNT,
    maxBytes: 386_814,
    realisticMaxBytes: 386_814,
    gates: {
      expectedRenders: EXPECTED_RENDER_COUNT,
      minStockAssets: 69,
    },
    checks: {
      realisticProfile: EXPECTED_RENDER_COUNT,
      emptyArea: EXPECTED_RENDER_COUNT * 2,
    },
    stockMosaic: {
      maxNeighborRatio: 0.192,
      averageNeighborRatio: 0.118,
      luminanceThreshold: STOCK_MOSAIC_LUMINANCE_THRESHOLD,
      maxAllowedNeighborRatio: STOCK_MOSAIC_MAX_NEIGHBOR_RATIO,
    },
    emptyArea: {
      profiles: [...EMPTY_AREA_PROFILE_IDS],
      evaluation: "rendered-and-resolved",
      maxObservedByFormat: {
        full: {
          square: 0.43,
          portrait: 0.48,
          story: 0.6,
        },
        realistic: {
          square: 0.538,
          portrait: 0.587,
          story: 0.642,
        },
      },
      limitsByFormat: { ...MAX_EMPTY_AREA_RATIO_BY_FORMAT },
      referenceMaxByFormat: {
        full: { ...REFERENCE_EMPTY_AREA_MAX_BY_PROFILE.full },
        realistic: { ...REFERENCE_EMPTY_AREA_MAX_BY_PROFILE.realistic },
      },
      warningThresholdPercentagePoints: EMPTY_AREA_WARNING_SLACK_PERCENTAGE_POINTS,
    },
    failures: [],
    failedDesignKeys: [],
    warnings: [],
    ...overrides,
  };
}

function validWarning(overrides: Record<string, unknown> = {}) {
  return {
    code: "empty-area-slack",
    designKey: "law-firm-vale-presente",
    segment: "LAW_FIRM",
    family: "vale-presente",
    format: "square",
    profile: "realistic",
    profileDescription: RESTRICTED_EMPTY_AREA_PROFILE,
    advertisingRestricted: true,
    emptyAreaRatio: 0.548,
    limitRatio: MAX_EMPTY_AREA_RATIO_BY_FORMAT.square,
    slackPercentagePoints: 0.2,
    ...overrides,
  };
}

describe("evaluateCatalogQa — catálogo fail-closed", () => {
  it("aceita somente QA v4 completo com o gate dHash de 10 bits", () => {
    const result = evaluateCatalogQa(validReport(), { failedDesignKeys: [] });
    expect(result.trusted).toBe(true);
    expect(result.failed.size).toBe(0);
  });

  it("mantém a distância dHash realista como observação, sem novo gate", () => {
    const result = evaluateCatalogQa(
      validReport({ realisticMinDHashHammingWithinSegmentAndFormat: 0 }),
      { failedDesignKeys: [] },
    );
    expect(result.trusted).toBe(true);
  });

  it("recusa relatório parcial, scope por segmento ou gate antigo", () => {
    expect(evaluateCatalogQa(validReport({ scope: "BARBERSHOP" }), { failedDesignKeys: [] }).trusted).toBe(false);
    expect(evaluateCatalogQa(validReport({ renders: EXPECTED_RENDER_COUNT - 1 }), { failedDesignKeys: [] }).trusted).toBe(false);
    expect(
      evaluateCatalogQa(
        validReport({ realisticRenders: EXPECTED_RENDER_COUNT - 1 }),
        { failedDesignKeys: [] },
      ).trusted,
    ).toBe(false);
    expect(
      evaluateCatalogQa(validReport({ minRequiredDHashHamming: 4 }), { failedDesignKeys: [] }).trusted,
    ).toBe(false);
    expect(
      evaluateCatalogQa(
        validReport({ realisticMinDHashHammingWithinSegmentAndFormat: undefined }),
        { failedDesignKeys: [] },
      ).trusted,
    ).toBe(false);
    expect(
      evaluateCatalogQa(validReport({ qaVersion: QA_REPORT_VERSION - 1 }), { failedDesignKeys: [] })
        .trusted,
    ).toBe(false);
    expect(
      evaluateCatalogQa(
        validReport({ gates: { expectedRenders: EXPECTED_RENDER_COUNT, minStockAssets: 68 } }),
        { failedDesignKeys: [] },
      ).trusted,
    ).toBe(false);
    expect(
      evaluateCatalogQa(
        validReport({ checks: { realisticProfile: 0, emptyArea: EXPECTED_RENDER_COUNT * 2 } }),
        { failedDesignKeys: [] },
      ).trusted,
    ).toBe(false);
    expect(
      evaluateCatalogQa(
        validReport({ checks: { realisticProfile: EXPECTED_RENDER_COUNT, emptyArea: EXPECTED_RENDER_COUNT } }),
        { failedDesignKeys: [] },
      ).trusted,
    ).toBe(false);
  });

  it("recusa mosaico ou área vazia fora da calibração vigente", () => {
    expect(
      evaluateCatalogQa(
        validReport({
          stockMosaic: {
            maxNeighborRatio: STOCK_MOSAIC_MAX_NEIGHBOR_RATIO + 0.01,
            averageNeighborRatio: 0.1,
            luminanceThreshold: STOCK_MOSAIC_LUMINANCE_THRESHOLD,
            maxAllowedNeighborRatio: STOCK_MOSAIC_MAX_NEIGHBOR_RATIO,
          },
        }),
        { failedDesignKeys: [] },
      ).trusted,
    ).toBe(false);

    const base = validReport().emptyArea as {
      profiles: string[];
      maxObservedByFormat: Record<string, Record<string, number>>;
      limitsByFormat: Record<string, number>;
      referenceMaxByFormat: Record<string, Record<string, number>>;
      warningThresholdPercentagePoints: number;
    };
    expect(
      evaluateCatalogQa(
        validReport({
          emptyArea: {
            ...base,
            maxObservedByFormat: {
              ...base.maxObservedByFormat,
              full: {
                ...base.maxObservedByFormat.full,
                story: MAX_EMPTY_AREA_RATIO_BY_FORMAT.story + 0.01,
              },
            },
          },
        }),
        { failedDesignKeys: [] },
      ).trusted,
    ).toBe(false);
    expect(
      evaluateCatalogQa(
        validReport({
          emptyArea: {
            ...base,
            profiles: ["full"],
          },
        }),
        { failedDesignKeys: [] },
      ).trusted,
    ).toBe(false);
    expect(
      evaluateCatalogQa(
        validReport({
          emptyArea: {
            ...base,
            referenceMaxByFormat: {
              ...base.referenceMaxByFormat,
              realistic: {
                ...base.referenceMaxByFormat.realistic,
                square: 0.4,
              },
            },
          },
        }),
        { failedDesignKeys: [] },
      ).trusted,
    ).toBe(false);
    expect(
      evaluateCatalogQa(
        validReport({
          emptyArea: {
            ...base,
            referenceMaxByFormat: {
              ...base.referenceMaxByFormat,
              full: {
                ...base.referenceMaxByFormat.full,
                square: 0.4,
              },
            },
          },
        }),
        { failedDesignKeys: [] },
      ).trusted,
    ).toBe(false);
  });

  it("recusa relatório com SHA duplicado ou arte acima de 400 KiB", () => {
    expect(evaluateCatalogQa(validReport({ uniqueSha256: EXPECTED_RENDER_COUNT - 1 }), { failedDesignKeys: [] })
      .trusted,
    ).toBe(false);
    expect(evaluateCatalogQa(validReport({ maxBytes: MAX_ART_BYTES + 1 }), { failedDesignKeys: [] }).trusted).toBe(
      false,
    );
    expect(evaluateCatalogQa(validReport({ maxBytes: undefined }), { failedDesignKeys: [] }).trusted).toBe(
      false,
    );
  });

  it("aceita alerta de folga pequena sem reprovar o design", () => {
    const result = evaluateCatalogQa(
      validReport({ warnings: [validWarning()] }),
      { failedDesignKeys: [] },
    );
    expect(result.trusted).toBe(true);
    expect(result.failed.size).toBe(0);
  });

  it("recusa alerta ausente, duplicado ou estruturalmente inválido", () => {
    expect(evaluateCatalogQa(validReport({ warnings: undefined }), { failedDesignKeys: [] }).trusted).toBe(false);
    expect(
      evaluateCatalogQa(validReport({ warnings: [validWarning(), validWarning()] }), { failedDesignKeys: [] })
        .trusted,
    ).toBe(false);
    expect(
      evaluateCatalogQa(
        validReport({ warnings: [validWarning({ profileDescription: EMPTY_AREA_PROFILE })] }),
        { failedDesignKeys: [] },
      ).trusted,
    ).toBe(false);
    expect(
      evaluateCatalogQa(
        validReport({ warnings: [validWarning({ advertisingRestricted: false })] }),
        { failedDesignKeys: [] },
      ).trusted,
    ).toBe(false);
    expect(
      evaluateCatalogQa(
        validReport({ warnings: [validWarning({ emptyAreaRatio: 0.56, slackPercentagePoints: -1 })] }),
        { failedDesignKeys: [] },
      ).trusted,
    ).toBe(false);
  });

  it("recusa limiar de alerta diferente de 3 pontos percentuais", () => {
    const emptyArea = validReport().emptyArea as Record<string, unknown>;
    expect(
      evaluateCatalogQa(
        validReport({
          emptyArea: {
            ...emptyArea,
            warningThresholdPercentagePoints: 2,
          },
        }),
        { failedDesignKeys: [] },
      ).trusted,
    ).toBe(false);
  });

  it("aceita falhas coerentes e mantém somente os designs reprovados em draft", () => {
    const result = evaluateCatalogQa(
      validReport({
        failures: [{ designKey: "barbershop-ouro-escuro", code: "fixture" }],
        failedDesignKeys: ["barbershop-ouro-escuro"],
      }),
      { failedDesignKeys: ["barbershop-ouro-escuro"] },
    );
    expect(result.trusted).toBe(true);
    expect([...result.failed]).toEqual(["barbershop-ouro-escuro"]);
  });

  it("recusa relatório e arquivo de falhas divergentes", () => {
    const result = evaluateCatalogQa(
      validReport({
        failures: [{ designKey: "barbershop-ouro-escuro" }],
        failedDesignKeys: ["barbershop-ouro-escuro"],
      }),
      { failedDesignKeys: [] },
    );
    expect(result.trusted).toBe(false);
    expect(result.failed.size).toBe(0);
  });

  it("recusa falha sem designKey coerente", () => {
    const result = evaluateCatalogQa(
      validReport({
        failures: [{ code: "fixture" }],
        failedDesignKeys: [],
      }),
      { failedDesignKeys: [] },
    );
    expect(result.trusted).toBe(false);
  });

  it("mantém as descrições dos dois perfis explícitas no contrato", () => {
    expect(FULL_EMPTY_AREA_PROFILE).toContain("full");
    expect(FULL_RESTRICTED_EMPTY_AREA_PROFILE).toContain("no-promotion");
    expect(EMPTY_AREA_PROFILE).toContain("realistic");
    expect(RESTRICTED_EMPTY_AREA_PROFILE).toContain("no-promotion");
  });
});
