import { describe, expect, it } from "vitest";
import { buildCatalogCandidate } from "./catalogPlan";
import { CatalogMergeError, mergeCatalogMonotonic } from "./catalogMerge";
import type { DesignSpec } from "./spec";

const candidate = buildCatalogCandidate();

function legacyExisting(): DesignSpec[] {
  return candidate.slice(0, 230).map((design) => ({ ...design, status: "active" }));
}

describe("merge monotônico do catálogo", () => {
  it("preserva byte a byte as 230 entradas legadas e anexa 92 drafts", () => {
    const existing = legacyExisting();
    const result = mergeCatalogMonotonic(existing, candidate);

    expect(result.preserved).toBe(230);
    expect(result.appended).toBe(92);
    expect(result.catalog.slice(0, 230)).toEqual(existing);
    expect(result.catalog.slice(230).every((entry) => entry.status === "draft")).toBe(true);
  });

  it("nunca rebaixa nem reescreve uma entrada existente", () => {
    const existing = legacyExisting();
    const result = mergeCatalogMonotonic(existing, candidate);
    const first = result.catalog[0];

    expect(first.status).toBe("active");
    expect(result.catalog).toHaveLength(322);
  });

  it("reprova drift imutável e identidade duplicada", () => {
    const existing = legacyExisting();
    const drifted = [
      { ...existing[0], layoutId: "outro-layout" },
      ...existing.slice(1),
    ];
    expect(() => mergeCatalogMonotonic(drifted, candidate)).toThrow(CatalogMergeError);

    expect(() =>
      mergeCatalogMonotonic([...existing, existing[0]], candidate),
    ).toThrow(/duplicada/);
  });

  it("não remove nem reordena entradas históricas fora do candidato", () => {
    const existing: DesignSpec[] = [
      ...legacyExisting(),
      { ...candidate[0], key: "historico-design", version: 7, status: "active" },
    ];
    const result = mergeCatalogMonotonic(existing, candidate);
    expect(result.catalog).toHaveLength(323);
    expect(result.catalog[230]).toEqual(existing[230]);
  });
});
