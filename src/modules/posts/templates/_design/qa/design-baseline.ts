import { createHash } from "node:crypto";
import fixtureJson from "./legacy-design-baseline-v4.json";
import type { DesignFormat } from "../spec";

export const LEGACY_BASELINE_SOURCE_REPORT_SHA256 =
  "6979dc19804516ac55251f49008241e84021a3d8181b2a617cbe84478d412f9b";
export const LEGACY_BASELINE_TUPLE_SHA256 =
  "d48de646de88900d12cd8ee8f7930a519317ffa55d03858ee4893d390c298b1e";
export const LEGACY_BASELINE_RENDER_COUNT = 690;
export const LEGACY_BASELINE_HASH_COUNT = LEGACY_BASELINE_RENDER_COUNT * 2;

export type DesignRenderProfile = "full" | "realistic";

export type LegacyBaselineRenderHash = {
  designKey: string;
  format: DesignFormat;
  profile: DesignRenderProfile;
  sha256: string;
};

export type LegacyBaselineFixture = {
  formatVersion: number;
  sourceReportSha256: string;
  tupleSha256: string;
  renders: LegacyBaselineRenderHash[];
};

export type LegacyBaselineMismatch = {
  designKey: string;
  format: DesignFormat;
  profile: DesignRenderProfile;
  reason: "missing-current-render" | "sha256-mismatch";
  expectedSha256: string;
  actualSha256: string | null;
};

export type LegacyBaselineComparison = {
  expectedLegacyRenders: number;
  matchedLegacyRenders: number;
  expectedLegacyRealisticRenders: number;
  matchedLegacyRealisticRenders: number;
  expectedLegacyHashes: number;
  matchedLegacyHashes: number;
  mismatches: LegacyBaselineMismatch[];
};

const FORMATS = new Set<DesignFormat>(["square", "portrait", "story"]);
const PROFILES = new Set<DesignRenderProfile>(["full", "realistic"]);
const SHA256 = /^[0-9a-f]{64}$/;

export const LEGACY_BASELINE_FIXTURE = fixtureJson as LegacyBaselineFixture;

export function legacyBaselineTupleKey(
  entry: Pick<LegacyBaselineRenderHash, "designKey" | "format" | "profile">,
): string {
  return `${entry.designKey}|${entry.format}|${entry.profile}`;
}

export function canonicalLegacyBaselinePayload(
  renders: readonly LegacyBaselineRenderHash[],
): string {
  return [...renders]
    .sort((left, right) =>
      legacyBaselineTupleKey(left).localeCompare(legacyBaselineTupleKey(right)),
    )
    .map(
      (entry) =>
        `${entry.designKey}|${entry.format}|${entry.profile}|${entry.sha256}`,
    )
    .join("\n") + "\n";
}

export function legacyBaselineTupleSha256(
  renders: readonly LegacyBaselineRenderHash[],
): string {
  return createHash("sha256")
    .update(canonicalLegacyBaselinePayload(renders))
    .digest("hex");
}

/** Valida a forma e a integridade do baseline compacto antes de compará-lo. */
export function validateLegacyBaselineFixture(
  fixture: LegacyBaselineFixture,
): string[] {
  const errors: string[] = [];
  if (fixture.formatVersion !== 1) errors.push("formatVersion desconhecido");
  if (fixture.sourceReportSha256 !== LEGACY_BASELINE_SOURCE_REPORT_SHA256) {
    errors.push("SHA-256 do relatório de origem divergente");
  }
  if (fixture.tupleSha256 !== LEGACY_BASELINE_TUPLE_SHA256) {
    errors.push("SHA-256 canônico dos tuples divergente");
  }
  if (!Array.isArray(fixture.renders)) {
    errors.push("renders ausente");
    return errors;
  }
  if (fixture.renders.length !== LEGACY_BASELINE_HASH_COUNT) {
    errors.push(
      `renders contém ${fixture.renders.length}; esperado ${LEGACY_BASELINE_HASH_COUNT}`,
    );
  }
  const keys = new Set<string>();
  let full = 0;
  let realistic = 0;
  for (const entry of fixture.renders) {
    if (!entry || typeof entry !== "object") {
      errors.push("render inválido");
      continue;
    }
    const key = legacyBaselineTupleKey(entry);
    if (keys.has(key)) errors.push(`tuple duplicado: ${key}`);
    keys.add(key);
    if (!entry.designKey) errors.push(`designKey ausente: ${key}`);
    if (!FORMATS.has(entry.format)) errors.push(`formato inválido: ${key}`);
    if (!PROFILES.has(entry.profile)) errors.push(`perfil inválido: ${key}`);
    if (!SHA256.test(entry.sha256)) errors.push(`SHA-256 inválido: ${key}`);
    if (entry.profile === "full") full += 1;
    if (entry.profile === "realistic") realistic += 1;
  }
  if (full !== LEGACY_BASELINE_RENDER_COUNT) {
    errors.push(`perfil full contém ${full}; esperado ${LEGACY_BASELINE_RENDER_COUNT}`);
  }
  if (realistic !== LEGACY_BASELINE_RENDER_COUNT) {
    errors.push(
      `perfil realistic contém ${realistic}; esperado ${LEGACY_BASELINE_RENDER_COUNT}`,
    );
  }
  const actualTupleSha256 = legacyBaselineTupleSha256(fixture.renders);
  if (actualTupleSha256 !== LEGACY_BASELINE_TUPLE_SHA256) {
    errors.push(
      `SHA-256 canônico calculado divergente: ${actualTupleSha256}`,
    );
  }
  return errors;
}

/**
 * Compara os 1.380 hashes legados por `designKey + format + profile`.
 * Renderes novos do lote A são ignorados; qualquer tuple legado ausente ou
 * com outro SHA-256 reprova o lote.
 */
export function compareLegacyBaseline(
  fixture: LegacyBaselineFixture,
  currentRenders: readonly LegacyBaselineRenderHash[],
): LegacyBaselineComparison {
  const fixtureErrors = validateLegacyBaselineFixture(fixture);
  if (fixtureErrors.length) {
    throw new Error(`Baseline legado inválido: ${fixtureErrors.join("; ")}`);
  }

  const expected = new Map(
    fixture.renders.map((entry) => [legacyBaselineTupleKey(entry), entry]),
  );
  const actual = new Map(
    currentRenders.map((entry) => [legacyBaselineTupleKey(entry), entry]),
  );
  const mismatches: LegacyBaselineMismatch[] = [];
  let matchedFull = 0;
  let matchedRealistic = 0;

  for (const [key, expectedEntry] of expected) {
    const actualEntry = actual.get(key);
    if (!actualEntry) {
      mismatches.push({
        designKey: expectedEntry.designKey,
        format: expectedEntry.format,
        profile: expectedEntry.profile,
        reason: "missing-current-render",
        expectedSha256: expectedEntry.sha256,
        actualSha256: null,
      });
      continue;
    }
    if (actualEntry.sha256 !== expectedEntry.sha256) {
      mismatches.push({
        designKey: expectedEntry.designKey,
        format: expectedEntry.format,
        profile: expectedEntry.profile,
        reason: "sha256-mismatch",
        expectedSha256: expectedEntry.sha256,
        actualSha256: actualEntry.sha256,
      });
      continue;
    }
    if (expectedEntry.profile === "full") matchedFull += 1;
    if (expectedEntry.profile === "realistic") matchedRealistic += 1;
  }

  return {
    expectedLegacyRenders: LEGACY_BASELINE_RENDER_COUNT,
    matchedLegacyRenders: matchedFull,
    expectedLegacyRealisticRenders: LEGACY_BASELINE_RENDER_COUNT,
    matchedLegacyRealisticRenders: matchedRealistic,
    expectedLegacyHashes: LEGACY_BASELINE_HASH_COUNT,
    matchedLegacyHashes: matchedFull + matchedRealistic,
    mismatches,
  };
}
