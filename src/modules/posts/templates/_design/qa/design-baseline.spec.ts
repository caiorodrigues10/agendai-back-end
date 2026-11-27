import { describe, expect, it } from "vitest";
import {
  compareLegacyBaseline,
  LEGACY_BASELINE_FIXTURE,
  LEGACY_BASELINE_HASH_COUNT,
  LEGACY_BASELINE_RENDER_COUNT,
  LEGACY_BASELINE_SOURCE_REPORT_SHA256,
  LEGACY_BASELINE_TUPLE_SHA256,
  legacyBaselineTupleSha256,
  validateLegacyBaselineFixture,
} from "./design-baseline";

describe("baseline legado de hashes", () => {
  it("fixa os 1.380 tuples do relatório v4 aceito", () => {
    expect(validateLegacyBaselineFixture(LEGACY_BASELINE_FIXTURE)).toEqual([]);
    expect(LEGACY_BASELINE_FIXTURE.renders).toHaveLength(LEGACY_BASELINE_HASH_COUNT);
    expect(
      LEGACY_BASELINE_FIXTURE.renders.filter((entry) => entry.profile === "full"),
    ).toHaveLength(LEGACY_BASELINE_RENDER_COUNT);
    expect(
      LEGACY_BASELINE_FIXTURE.renders.filter((entry) => entry.profile === "realistic"),
    ).toHaveLength(LEGACY_BASELINE_RENDER_COUNT);
    expect(LEGACY_BASELINE_FIXTURE.sourceReportSha256).toBe(
      LEGACY_BASELINE_SOURCE_REPORT_SHA256,
    );
    expect(legacyBaselineTupleSha256(LEGACY_BASELINE_FIXTURE.renders)).toBe(
      LEGACY_BASELINE_TUPLE_SHA256,
    );
  });

  it("aceita a reprodução exata e ignora apenas os renders novos", () => {
    const result = compareLegacyBaseline(LEGACY_BASELINE_FIXTURE, [
      ...LEGACY_BASELINE_FIXTURE.renders,
      {
        designKey: "barbershop-grade-modular",
        format: "square",
        profile: "full",
        sha256: "a".repeat(64),
      },
    ]);
    expect(result.matchedLegacyHashes).toBe(LEGACY_BASELINE_HASH_COUNT);
    expect(result.mismatches).toEqual([]);
  });

  it("reprova hash divergente e render legado ausente", () => {
    const changed = LEGACY_BASELINE_FIXTURE.renders.map((entry, index) =>
      index === 0 ? { ...entry, sha256: "b".repeat(64) } : entry,
    );
    const changedResult = compareLegacyBaseline(LEGACY_BASELINE_FIXTURE, changed);
    expect(changedResult.mismatches).toEqual([
      {
        designKey: LEGACY_BASELINE_FIXTURE.renders[0].designKey,
        format: LEGACY_BASELINE_FIXTURE.renders[0].format,
        profile: LEGACY_BASELINE_FIXTURE.renders[0].profile,
        reason: "sha256-mismatch",
        expectedSha256: LEGACY_BASELINE_FIXTURE.renders[0].sha256,
        actualSha256: "b".repeat(64),
      },
    ]);

    const missing = compareLegacyBaseline(
      LEGACY_BASELINE_FIXTURE,
      LEGACY_BASELINE_FIXTURE.renders.slice(1),
    );
    expect(missing.mismatches).toEqual([
      {
        designKey: LEGACY_BASELINE_FIXTURE.renders[0].designKey,
        format: LEGACY_BASELINE_FIXTURE.renders[0].format,
        profile: LEGACY_BASELINE_FIXTURE.renders[0].profile,
        reason: "missing-current-render",
        expectedSha256: LEGACY_BASELINE_FIXTURE.renders[0].sha256,
        actualSha256: null,
      },
    ]);
  });
});
