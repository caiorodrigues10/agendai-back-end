/// <reference types="vitest/globals" />
import { describe, expect, it } from "vitest";
import {
  evaluateCatalogQa,
  EXPECTED_RENDER_COUNT,
  MAX_ART_BYTES,
  MIN_SAME_SEGMENT_FORMAT_HAMMING,
} from "./qa-policy";

function validReport(overrides: Record<string, unknown> = {}) {
  return {
    scope: "ALL",
    expectedRenders: EXPECTED_RENDER_COUNT,
    renders: EXPECTED_RENDER_COUNT,
    minRequiredDHashHamming: MIN_SAME_SEGMENT_FORMAT_HAMMING,
    uniqueSha256: EXPECTED_RENDER_COUNT,
    maxBytes: 386_814,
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
      evaluateCatalogQa(validReport({ minRequiredDHashHamming: 4 }), { failedDesignKeys: [] }).trusted,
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
