import { describe, expect, it } from "vitest";
import generated from "./catalog.generated.json";
import {
  buildCatalogCandidate,
  catalogCandidateFingerprint,
  catalogCandidateInventory,
} from "./catalogPlan";

const current = generated as unknown as Array<Record<string, unknown>>;

function withoutStatus(entry: Record<string, unknown>): Record<string, unknown> {
  const { status: _status, ...rest } = entry;
  return rest;
}

describe("plano puro do catálogo", () => {
  it("mantém as 230 specs legadas e anexa as 92 do lote A", () => {
    const candidate = buildCatalogCandidate();
    expect(candidate).toHaveLength(322);
    expect(candidate.slice(0, 230).map(withoutStatus)).toEqual(
      current.slice(0, 230).map(withoutStatus),
    );
    expect(candidate.slice(230).map(withoutStatus)).toEqual(
      current.slice(230).map(withoutStatus),
    );
    expect(new Set(candidate.map((design) => `${design.key}@${design.version}`)).size).toBe(
      322,
    );
  });

  it("mantém as 14 famílias em cada segmento e a ordem aditiva", () => {
    const candidate = buildCatalogCandidate();
    for (const segment of new Set(candidate.map((design) => design.segments[0]))) {
      expect(candidate.filter((design) => design.segments.includes(segment))).toHaveLength(
        14,
      );
    }
    expect(candidate.slice(0, 230).every((design) => !design.capabilities)).toBe(true);
    expect(candidate.slice(230).every((design) => Boolean(design.capabilities))).toBe(true);
  });

  it("gera fingerprint e inventário determinísticos", () => {
    const candidate = buildCatalogCandidate();
    expect(catalogCandidateFingerprint(candidate)).toBe(
      catalogCandidateFingerprint(buildCatalogCandidate()),
    );
    expect(catalogCandidateFingerprint(candidate)).toMatch(/^[0-9a-f]{64}$/);
    const inventory = catalogCandidateInventory(candidate);
    expect(inventory).toHaveLength(322);
    expect(new Set(inventory.map((entry) => `${entry.key}@${entry.version}`)).size).toBe(
      322,
    );
  });
});
