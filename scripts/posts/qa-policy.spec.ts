/// <reference types="vitest/globals" />
import { describe, expect, it } from "vitest";
import {
  EMPTY_AREA_PROFILE,
  evaluateCatalogQa,
  EXPECTED_RENDER_COUNT,
  MAX_ART_BYTES,
  MAX_EMPTY_AREA_RATIO_BY_FORMAT,
  MIN_SAME_SEGMENT_FORMAT_HAMMING,
  QA_REPORT_VERSION,
  REFERENCE_EMPTY_AREA_MAX_BY_FORMAT,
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
      emptyArea: EXPECTED_RENDER_COUNT,
    },
    stockMosaic: {
      maxNeighborRatio: 0.192,
      averageNeighborRatio: 0.118,
      luminanceThreshold: STOCK_MOSAIC_LUMINANCE_THRESHOLD,
      maxAllowedNeighborRatio: STOCK_MOSAIC_MAX_NEIGHBOR_RATIO,
    },
    emptyArea: {
      profile: EMPTY_AREA_PROFILE,
      restrictedProfile: RESTRICTED_EMPTY_AREA_PROFILE,
      evaluation: "rendered-and-resolved",
      maxObservedByFormat: {
        square: 0.538,
        portrait: 0.587,
        story: 0.642,
      },
      limitsByFormat: { ...MAX_EMPTY_AREA_RATIO_BY_FORMAT },
      referenceMaxByFormat: { ...REFERENCE_EMPTY_AREA_MAX_BY_FORMAT },
    },
    failures: [],
    failedDesignKeys: [],
    ...overrides,
  };
}

describe("evaluateCatalogQa — catálogo fail-closed", () => {
  it("aceita somente QA completo com o gate dHash de 10 bits", () => {
    const result = evaluateCatalogQa(validReport(), { failedDesignKeys: [] });
    expect(result.trusted).toBe(true);
    expect(result.failed.size).toBe(0);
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
        validReport({ checks: { realisticProfile: 0, emptyArea: EXPECTED_RENDER_COUNT } }),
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

    const emptyArea = validReport().emptyArea as {
      profile: string;
      maxObservedByFormat: Record<string, number>;
      limitsByFormat: Record<string, number>;
      referenceMaxByFormat: Record<string, number>;
    };
    expect(
      evaluateCatalogQa(
        validReport({
          emptyArea: {
            ...emptyArea,
            maxObservedByFormat: {
              ...emptyArea.maxObservedByFormat,
              story: MAX_EMPTY_AREA_RATIO_BY_FORMAT.story + 0.01,
            },
          },
        }),
        { failedDesignKeys: [] },
      ).trusted,
    ).toBe(false);
  });

  it("recusa relatório com SHA duplicado ou arte acima de 400 KiB", () => {
    expect(
      evaluateCatalogQa(validReport({ uniqueSha256: EXPECTED_RENDER_COUNT - 1 }), { failedDesignKeys: [] })
        .trusted,
    ).toBe(false);
    expect(
      evaluateCatalogQa(validReport({ maxBytes: MAX_ART_BYTES + 1 }), { failedDesignKeys: [] }).trusted,
    ).toBe(false);
    expect(evaluateCatalogQa(validReport({ maxBytes: undefined }), { failedDesignKeys: [] }).trusted).toBe(
      false,
    );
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
});
