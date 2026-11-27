/// <reference types="vitest/globals" />
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  buildCatalogCandidate,
  catalogCandidateFingerprint,
  catalogCandidateInventory,
} from "../../src/modules/posts/templates/_design/catalogPlan";
import { PHASE_A_DESIGN_FAMILY_IDS } from "../../src/modules/posts/templates/_design/families";
import {
  LEGACY_BASELINE_FIXTURE,
  LEGACY_BASELINE_SOURCE_REPORT_SHA256,
  LEGACY_BASELINE_TUPLE_SHA256,
} from "../../src/modules/posts/templates/_design/qa/design-baseline";
import { computeRenderImplementationFingerprint } from "../../src/modules/posts/templates/_design/qa/renderFingerprint";
import { DESIGN_FORMAT_DIMS, type DesignFormat } from "../../src/modules/posts/templates/_design/spec";
import {
  EMPTY_AREA_PROFILE,
  EMPTY_AREA_PROFILE_IDS,
  EMPTY_AREA_WARNING_SLACK_PERCENTAGE_POINTS,
  evaluateCatalogQa,
  EXPECTED_LEGACY_RENDER_COUNT,
  EXPECTED_RENDER_COUNT,
  FULL_EMPTY_AREA_PROFILE,
  FULL_RESTRICTED_EMPTY_AREA_PROFILE,
  LEGACY_QA_REPORT_VERSION,
  MAX_ART_BYTES,
  MAX_EMPTY_AREA_RATIO_BY_FORMAT,
  MIN_SAME_SEGMENT_FORMAT_HAMMING,
  PHASE_A_DESIGN_COUNT,
  QA_REPORT_VERSION,
  REFERENCE_EMPTY_AREA_MAX_BY_PROFILE,
  RESTRICTED_EMPTY_AREA_PROFILE,
} from "./qa-policy";
import {
  STOCK_MOSAIC_LUMINANCE_THRESHOLD,
  STOCK_MOSAIC_MAX_NEIGHBOR_RATIO,
} from "./stock-assets";

const candidate = buildCatalogCandidate();
const formats: readonly DesignFormat[] = ["square", "portrait", "story"];
const referenceFamilies = new Set(["ouro-escuro", "foto-cheia-cartao"]);
const familyIds = [...new Set(candidate.map((design) => design.layoutId))];

/**
 * Máximos sintéticos do fixture: sempre ≥ ao máximo de referência e com pelo
 * menos 3 pontos percentuais de folga, para que nenhum alerta seja obrigatório.
 */
const OBSERVED_EMPTY_AREA = {
  full: { square: 0.43, portrait: 0.48, story: 0.6 },
  realistic: { square: 0.45, portrait: 0.5, story: 0.6 },
} as const;

type Detail = Record<string, unknown>;
type Profile = "full" | "realistic";

function legacyHash(designKey: string, format: DesignFormat, profile: Profile): string {
  const entry = LEGACY_BASELINE_FIXTURE.renders.find(
    (item) =>
      item.designKey === designKey && item.format === format && item.profile === profile,
  );
  if (!entry) throw new Error(`Baseline ausente: ${designKey}/${format}/${profile}`);
  return entry.sha256;
}

function isLegacy(designKey: string): boolean {
  return LEGACY_BASELINE_FIXTURE.renders.some((item) => item.designKey === designKey);
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function expectedMimeType(photoTreatment: string): string {
  return photoTreatment === "none" || photoTreatment === "optional"
    ? "image/png"
    : "image/jpeg";
}

function popcount(hex: string): number {
  let count = 0;
  for (const character of hex) {
    count += Number.parseInt(character, 16).toString(2).split("1").length - 1;
  }
  return count;
}

function hamming(left: string, right: string): number {
  let distance = 0;
  for (let index = 0; index < left.length; index += 1) {
    distance += popcount(
      (Number.parseInt(left[index]!, 16) ^ Number.parseInt(right[index]!, 16))
        .toString(16)
        .padStart(1, "0"),
    );
  }
  return distance;
}

/**
 * dHash sintético com distância garantida ≥ 10 entre famílias do mesmo
 * segmento/formato: 4 bits de identidade repetidos 10 vezes + sal do
 * segmento/formato nos 24 bits baixos.
 */
function dHashFor(family: string, segment: string, format: string): string {
  const index = familyIds.indexOf(family);
  if (index < 0 || index >= 16) throw new Error(`Família fora do código: ${family}`);
  let identity = 0n;
  for (let bit = 0; bit < 4; bit += 1) {
    if ((index >> bit) & 1) {
      for (let repeat = 0; repeat < 10; repeat += 1) {
        identity |= 1n << BigInt(bit * 10 + repeat);
      }
    }
  }
  const salt = BigInt(parseInt(sha256(`${segment}|${format}`).slice(0, 6), 16)) & 0xffffffn;
  return ((identity << 24n) | salt).toString(16).padStart(16, "0");
}

function emptyAreaRatioFor(profile: Profile, format: DesignFormat, family: string): number {
  return referenceFamilies.has(family)
    ? REFERENCE_EMPTY_AREA_MAX_BY_PROFILE[profile][format]
    : OBSERVED_EMPTY_AREA[profile][format];
}

function designFormats(design: (typeof candidate)[number]): readonly DesignFormat[] {
  return design.capabilities?.formats ?? formats;
}

function renderDetails(profile: Profile): Detail[] {
  return candidate.flatMap((design, designIndex) =>
    formats.map((format, formatIndex) => ({
      designKey: design.key,
      designVersion: design.version,
      family: design.layoutId,
      segment: design.segments[0],
      format,
      profile,
      width: DESIGN_FORMAT_DIMS[format].w,
      height: DESIGN_FORMAT_DIMS[format].h,
      bytes: 180_000 + ((designIndex * 3 + formatIndex) % 400) * 100,
      mimeType: expectedMimeType(design.variant.photoTreatment),
      sha256: isLegacy(design.key)
        ? legacyHash(design.key, format, profile)
        : sha256(`${profile}:${design.key}:${format}`),
      dHash: dHashFor(design.layoutId, design.segments[0]!, format),
      emptyAreaRatio: emptyAreaRatioFor(profile, format, design.layoutId),
    })),
  );
}

function uniqueCount(details: Detail[], field: string): number {
  return new Set(details.map((detail) => String(detail[field]))).size;
}

function minHamming(details: Detail[], scoped: boolean): number {
  const groups = new Map<string, Detail[]>();
  for (const detail of details) {
    const key = scoped ? `${detail.segment}|${detail.format}` : "global";
    const group = groups.get(key) ?? [];
    group.push(detail);
    groups.set(key, group);
  }
  let minimum = 64;
  for (const group of groups.values()) {
    for (let left = 0; left < group.length; left += 1) {
      for (let right = left + 1; right < group.length; right += 1) {
        minimum = Math.min(minimum, hamming(group[left]!.dHash as string, group[right]!.dHash as string));
      }
    }
  }
  return minimum;
}

function aggregates(fullDetails: Detail[], realisticDetails: Detail[]): Record<string, number> {
  return {
    uniqueSha256: uniqueCount(fullDetails, "sha256"),
    realisticUniqueSha256: uniqueCount(realisticDetails, "sha256"),
    uniqueDHash: uniqueCount(fullDetails, "dHash"),
    realisticUniqueDHash: uniqueCount(realisticDetails, "dHash"),
    maxBytes: Math.max(...fullDetails.map((detail) => Number(detail.bytes))),
    realisticMaxBytes: Math.max(...realisticDetails.map((detail) => Number(detail.bytes))),
    totalBytes: fullDetails.reduce((sum, detail) => sum + Number(detail.bytes), 0),
    realisticTotalBytes: realisticDetails.reduce(
      (sum, detail) => sum + Number(detail.bytes),
      0,
    ),
    minDHashHammingWithinSegmentAndFormat: minHamming(fullDetails, true),
    realisticMinDHashHammingWithinSegmentAndFormat: minHamming(realisticDetails, true),
    minDHashHammingGlobal: minHamming(fullDetails, false),
  };
}

function emptyAreaSnapshot() {
  return {
    profiles: [...EMPTY_AREA_PROFILE_IDS],
    evaluation: "rendered-and-resolved",
    maxObservedByFormat: {
      full: { ...OBSERVED_EMPTY_AREA.full },
      realistic: { ...OBSERVED_EMPTY_AREA.realistic },
    },
    limitsByFormat: { ...MAX_EMPTY_AREA_RATIO_BY_FORMAT },
    referenceMaxByFormat: {
      full: { ...REFERENCE_EMPTY_AREA_MAX_BY_PROFILE.full },
      realistic: { ...REFERENCE_EMPTY_AREA_MAX_BY_PROFILE.realistic },
    },
    warningThresholdPercentagePoints: EMPTY_AREA_WARNING_SLACK_PERCENTAGE_POINTS,
  };
}

function serviceCapacityDetail(): Detail[] {
  return candidate
    .filter((design) => PHASE_A_DESIGN_FAMILY_IDS.includes(design.layoutId))
    .flatMap((design) =>
      designFormats(design).flatMap((format) => {
        const { min, max } = design.capabilities!.serviceCapacity;
        const scenarios: Detail[] = [];
        for (let count = min; count <= max; count += 1) {
          scenarios.push({
            designKey: design.key,
            designVersion: design.version,
            family: design.layoutId,
            segment: design.segments[0],
            format,
            requestedServices: count,
            renderedServices: count,
            hasServicesBox: count > 0,
            geometryValid: true,
          });
        }
        return scenarios;
      }),
    );
}

function optionalPhotoDetail(): Detail[] {
  return candidate
    .filter((design) => PHASE_A_DESIGN_FAMILY_IDS.includes(design.layoutId))
    .flatMap((design) =>
      designFormats(design).map((format) => ({
        designKey: design.key,
        designVersion: design.version,
        family: design.layoutId,
        segment: design.segments[0],
        format,
        photoApplied: true,
        width: DESIGN_FORMAT_DIMS[format].w,
        height: DESIGN_FORMAT_DIMS[format].h,
        bytes: 210_000,
        mimeType: "image/jpeg",
        sha256: sha256(`photo:${design.key}:${format}`),
        geometryValid: true,
      })),
    );
}

type ReviewSheet = { file: string; sha256?: string; bytes: number };

function contactSheets(): { files: ReviewSheet[]; paths: string[] } {
  const files: ReviewSheet[] = Array.from({ length: 8 }, (_, index) => ({
    file: `tmp/review-pack-A/lote-a-${String(index + 1).padStart(2, "0")}.jpg`,
    sha256: sha256(`sheet:${index}`),
    bytes: 40_000 + index,
  }));
  return { files, paths: files.map((file) => file.file) };
}

type DetailTransform = (details: Detail[], profile: Profile) => Detail[];

function validV5Report(
  overrides: Record<string, unknown> = {},
  transform?: DetailTransform,
): Record<string, unknown> {
  const fullDetails = transform
    ? transform(renderDetails("full"), "full")
    : renderDetails("full");
  const realisticDetails = transform
    ? transform(renderDetails("realistic"), "realistic")
    : renderDetails("realistic");
  const inventorySha256 = sha256(JSON.stringify(catalogCandidateInventory(candidate)));
  const sheets = contactSheets();
  const serviceScenarios = serviceCapacityDetail();
  const photoScenarios = optionalPhotoDetail();

  return {
    qaVersion: QA_REPORT_VERSION,
    scope: "ALL",
    catalogCandidateSha256: catalogCandidateFingerprint(candidate),
    catalogInventorySha256: inventorySha256,
    renderImplementation: computeRenderImplementationFingerprint(),
    legacyBaseline: {
      reportSha256: LEGACY_BASELINE_SOURCE_REPORT_SHA256,
      tupleSha256: LEGACY_BASELINE_TUPLE_SHA256,
      expectedLegacyHashes: EXPECTED_LEGACY_RENDER_COUNT * 2,
      matchedLegacyHashes: EXPECTED_LEGACY_RENDER_COUNT * 2,
      expectedLegacyRenders: EXPECTED_LEGACY_RENDER_COUNT,
      matchedLegacyRenders: EXPECTED_LEGACY_RENDER_COUNT,
      expectedLegacyRealisticRenders: EXPECTED_LEGACY_RENDER_COUNT,
      matchedLegacyRealisticRenders: EXPECTED_LEGACY_RENDER_COUNT,
      mismatches: [],
    },
    expectedRenders: EXPECTED_RENDER_COUNT,
    renders: EXPECTED_RENDER_COUNT,
    expectedRealisticRenders: EXPECTED_RENDER_COUNT,
    realisticRenders: EXPECTED_RENDER_COUNT,
    minRequiredDHashHamming: MIN_SAME_SEGMENT_FORMAT_HAMMING,
    gates: {
      expectedRenders: EXPECTED_RENDER_COUNT,
      minStockAssets: 69,
      dHashHamming: MIN_SAME_SEGMENT_FORMAT_HAMMING,
      maxArtBytes: MAX_ART_BYTES,
    },
    checks: {
      ownerOnly: EXPECTED_RENDER_COUNT * 3,
      contrast: EXPECTED_RENDER_COUNT * 2,
      geometry: EXPECTED_RENDER_COUNT * 2,
      realisticProfile: EXPECTED_RENDER_COUNT,
      emptyArea: EXPECTED_RENDER_COUNT * 2,
      determinism: EXPECTED_RENDER_COUNT,
      serviceCapacity: serviceScenarios.length,
      optionalPhoto: photoScenarios.length,
      restrictedGate: 84,
    },
    stockMosaic: {
      maxNeighborRatio: 0.192,
      averageNeighborRatio: 0.118,
      luminanceThreshold: STOCK_MOSAIC_LUMINANCE_THRESHOLD,
      maxAllowedNeighborRatio: STOCK_MOSAIC_MAX_NEIGHBOR_RATIO,
    },
    emptyArea: emptyAreaSnapshot(),
    ...aggregates(fullDetails, realisticDetails),
    failures: [],
    failedDesignKeys: [],
    warnings: [],
    contactSheets: sheets.paths,
    reviewPack: { files: sheets.files },
    serviceCapacityDetail: serviceScenarios,
    optionalPhotoDetail: photoScenarios,
    rendersDetail: fullDetails,
    realisticRendersDetail: realisticDetails,
    ...overrides,
  };
}

function validV4Report(overrides: Record<string, unknown> = {}) {
  const legacy = candidate.slice(0, 230);
  const details = (profile: Profile) =>
    legacy.flatMap((design) =>
      formats.map((format) => ({
        designKey: design.key,
        format,
        profile,
        sha256: legacyHash(design.key, format, profile),
      })),
    );
  return {
    qaVersion: LEGACY_QA_REPORT_VERSION,
    scope: "ALL",
    expectedRenders: EXPECTED_LEGACY_RENDER_COUNT,
    renders: EXPECTED_LEGACY_RENDER_COUNT,
    expectedRealisticRenders: EXPECTED_LEGACY_RENDER_COUNT,
    realisticRenders: EXPECTED_LEGACY_RENDER_COUNT,
    minRequiredDHashHamming: MIN_SAME_SEGMENT_FORMAT_HAMMING,
    minDHashHammingWithinSegmentAndFormat: MIN_SAME_SEGMENT_FORMAT_HAMMING,
    realisticMinDHashHammingWithinSegmentAndFormat: 0,
    uniqueSha256: EXPECTED_LEGACY_RENDER_COUNT,
    realisticUniqueSha256: EXPECTED_LEGACY_RENDER_COUNT,
    maxBytes: 386_814,
    realisticMaxBytes: 386_814,
    gates: {
      expectedRenders: EXPECTED_LEGACY_RENDER_COUNT,
      minStockAssets: 69,
    },
    checks: {
      realisticProfile: EXPECTED_LEGACY_RENDER_COUNT,
      emptyArea: EXPECTED_LEGACY_RENDER_COUNT * 2,
    },
    stockMosaic: {
      maxNeighborRatio: 0.192,
      averageNeighborRatio: 0.118,
      luminanceThreshold: STOCK_MOSAIC_LUMINANCE_THRESHOLD,
      maxAllowedNeighborRatio: STOCK_MOSAIC_MAX_NEIGHBOR_RATIO,
    },
    emptyArea: emptyAreaSnapshot(),
    failures: [],
    failedDesignKeys: [],
    warnings: [],
    rendersDetail: details("full"),
    realisticRendersDetail: details("realistic"),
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

function phaseAFailure(designKey: string, format: DesignFormat = "square") {
  return { designKey, format, code: "geometry", message: "fixture de reprovação" };
}

function legacyWarningPair(keys: string[], format: DesignFormat, profile: Profile) {
  const designs = keys.map((key) => candidate.find((design) => design.key === key)!);
  return designs.map((design) => ({
    code: "legacy-cohort",
    designKey: design.key,
    segment: design.segments[0],
    family: design.layoutId,
    format,
    profile,
    originalCode: "dhash-not-distinct",
    message: "colisão legada legada mantida como alerta informativo",
  }));
}

describe("evaluateCatalogQa — catálogo fail-closed", () => {
  it("aceita QA v5 completo e recalcula os 1.380 hashes legados", () => {
    const result = evaluateCatalogQa(validV5Report(), { failedDesignKeys: [] });
    expect(result.trusted).toBe(true);
    expect(result.coverage).toBe("full");
    expect(result.failed.size).toBe(0);
  });

  it("aceita QA v4 legado, mas sem ativar o lote A", () => {
    const result = evaluateCatalogQa(validV4Report(), { failedDesignKeys: [] });
    expect(result.trusted).toBe(true);
    expect(result.coverage).toBe("legacy");
  });

  it("recusa QA v5 sem fingerprint do renderer ou com fingerprint divergente", () => {
    const without = validV5Report();
    delete (without as Record<string, unknown>).renderImplementation;
    expect(evaluateCatalogQa(without, { failedDesignKeys: [] }).trusted).toBe(false);

    expect(
      evaluateCatalogQa(
        validV5Report({
          renderImplementation: {
            ...computeRenderImplementationFingerprint(),
            sha256: "0".repeat(64),
          },
        }),
        { failedDesignKeys: [] },
      ).trusted,
    ).toBe(false);

    expect(
      evaluateCatalogQa(
        validV5Report({
          renderImplementation: { ...computeRenderImplementationFingerprint(), version: 999 },
        }),
        { failedDesignKeys: [] },
      ).trusted,
    ).toBe(false);
  });

  it("recusa review pack com identidade incompleta", () => {
    const sheets = contactSheets();
    expect(
      evaluateCatalogQa(
        validV5Report({
          contactSheets: sheets.paths,
          reviewPack: { files: sheets.files.slice(0, 7) },
        }),
        { failedDesignKeys: [] },
      ).trusted,
    ).toBe(false);

    const broken = contactSheets();
    broken.files[0] = { ...broken.files[0]!, sha256: "z".repeat(64) };
    expect(
      evaluateCatalogQa(
        validV5Report({
          contactSheets: broken.paths,
          reviewPack: { files: broken.files },
        }),
        { failedDesignKeys: [] },
      ).trusted,
    ).toBe(false);

    const unhashed = contactSheets();
    unhashed.files[2] = { file: unhashed.files[2]!.file, bytes: 1 };
    expect(
      evaluateCatalogQa(
        validV5Report({
          contactSheets: unhashed.paths,
          reviewPack: { files: unhashed.files },
        }),
        { failedDesignKeys: [] },
      ).trusted,
    ).toBe(false);
  });

  it("recusa distância dHash realista abaixo de 10 no QA v5", () => {
    expect(
      evaluateCatalogQa(
        validV5Report({ realisticMinDHashHammingWithinSegmentAndFormat: 0 }),
        { failedDesignKeys: [] },
      ).trusted,
    ).toBe(false);
  });

  it("recusa colisão dHash nova↔legada mesmo quando os agregados batem", () => {
    const phaseADesign = candidate.find((design) =>
      PHASE_A_DESIGN_FAMILY_IDS.includes(design.layoutId),
    )!;
    const segment = phaseADesign.segments[0]!;
    const legacyPeer = candidate.find(
      (design) =>
        design.segments[0] === segment &&
        !PHASE_A_DESIGN_FAMILY_IDS.includes(design.layoutId),
    )!;
    const result = evaluateCatalogQa(
      validV5Report({}, (details, profile) => {
        if (profile !== "full") return details;
        const peer = details.find(
          (detail) =>
            detail.designKey === legacyPeer.key && detail.format === "square",
        );
        return details.map((detail) =>
          detail.designKey === phaseADesign.key && detail.format === "square"
            ? { ...detail, dHash: peer!.dHash }
            : detail,
        );
      }),
      { failedDesignKeys: [] },
    );
    expect(result.trusted).toBe(false);
  });

  it("mantém colisão legada↔legada como alerta informativo, sem reprovar", () => {
    const segment = "BARBERSHOP";
    const legacyPair = candidate
      .filter(
        (design) =>
          design.segments[0] === segment &&
          !PHASE_A_DESIGN_FAMILY_IDS.includes(design.layoutId),
      )
      .slice(0, 2)
      .map((design) => design.key);
    const result = evaluateCatalogQa(
      validV5Report(
        { warnings: legacyWarningPair(legacyPair, "square", "full") },
        (details, profile) => {
          if (profile !== "full") return details;
          const target = details.find(
            (detail) =>
              detail.designKey === legacyPair[1] && detail.format === "square",
          );
          return details.map((detail) =>
            detail.designKey === legacyPair[0] && detail.format === "square"
              ? { ...detail, dHash: target!.dHash }
              : detail,
          );
        },
      ),
      { failedDesignKeys: [] },
    );
    expect(result.trusted).toBe(true);
    expect(result.failed.size).toBe(0);
  });

  it("recusa relatório parcial, scope por segmento ou gate antigo", () => {
    expect(evaluateCatalogQa(validV5Report({ scope: "BARBERSHOP" }), { failedDesignKeys: [] }).trusted).toBe(false);
    expect(evaluateCatalogQa(validV5Report({ renders: EXPECTED_RENDER_COUNT - 1 }), { failedDesignKeys: [] }).trusted).toBe(false);
    expect(
      evaluateCatalogQa(
        validV5Report({ realisticRenders: EXPECTED_RENDER_COUNT - 1 }),
        { failedDesignKeys: [] },
      ).trusted,
    ).toBe(false);
    expect(
      evaluateCatalogQa(
        validV5Report({ minRequiredDHashHamming: 4 }),
        { failedDesignKeys: [] },
      ).trusted,
    ).toBe(false);
    expect(
      evaluateCatalogQa(
        validV5Report({ qaVersion: QA_REPORT_VERSION + 1 }),
        { failedDesignKeys: [] },
      ).trusted,
    ).toBe(false);
    expect(
      evaluateCatalogQa(
        validV5Report({
          gates: {
            expectedRenders: EXPECTED_RENDER_COUNT,
            minStockAssets: 68,
            dHashHamming: MIN_SAME_SEGMENT_FORMAT_HAMMING,
            maxArtBytes: MAX_ART_BYTES,
          },
        }),
        { failedDesignKeys: [] },
      ).trusted,
    ).toBe(false);
    const checks = validV5Report().checks as Record<string, number>;
    expect(
      evaluateCatalogQa(
        validV5Report({ checks: { ...checks, realisticProfile: 0 } }),
        { failedDesignKeys: [] },
      ).trusted,
    ).toBe(false);
    expect(
      evaluateCatalogQa(
        validV5Report({ checks: { ...checks, serviceCapacity: checks.serviceCapacity! - 1 } }),
        { failedDesignKeys: [] },
      ).trusted,
    ).toBe(false);
    expect(
      evaluateCatalogQa(
        validV5Report({ checks: { ...checks, determinism: 0 } }),
        { failedDesignKeys: [] },
      ).trusted,
    ).toBe(false);
  });

  it("recusa inventário, fingerprint ou baseline divergentes", () => {
    expect(
      evaluateCatalogQa(validV5Report({ catalogCandidateSha256: "0".repeat(64) }), {
        failedDesignKeys: [],
      }).trusted,
    ).toBe(false);

    const details = validV5Report().rendersDetail as Detail[];
    const changed = details.map((detail, index) =>
      index === 0 ? { ...detail, sha256: "f".repeat(64) } : detail,
    );
    expect(
      evaluateCatalogQa(validV5Report({ rendersDetail: changed }), {
        failedDesignKeys: [],
      }).trusted,
    ).toBe(false);
  });

  it("recusa agregado que não bate com os detalhes completos", () => {
    const details = validV5Report().rendersDetail as Detail[];
    const inflated = details.map((detail, index) =>
      index === 0 ? { ...detail, bytes: Number(detail.bytes) + 1 } : detail,
    );
    expect(
      evaluateCatalogQa(validV5Report({ rendersDetail: inflated }), {
        failedDesignKeys: [],
      }).trusted,
    ).toBe(false);

    const missingField = details.map((detail, index) => {
      if (index !== 0) return detail;
      const { emptyAreaRatio: _omitted, ...rest } = detail;
      return rest;
    });
    expect(
      evaluateCatalogQa(validV5Report({ rendersDetail: missingField }), {
        failedDesignKeys: [],
      }).trusted,
    ).toBe(false);
  });

  it("recusa detalhe com dimensão, MIME ou bytes fora do contrato", () => {
    const details = validV5Report().rendersDetail as Detail[];
    const retype = details.map((detail, index) =>
      index === 0 ? { ...detail, mimeType: "image/webp" } : detail,
    );
    expect(
      evaluateCatalogQa(validV5Report({ rendersDetail: retype }), {
        failedDesignKeys: [],
      }).trusted,
    ).toBe(false);

    const resize = details.map((detail, index) =>
      index === 0 ? { ...detail, width: 720 } : detail,
    );
    expect(
      evaluateCatalogQa(validV5Report({ rendersDetail: resize }), {
        failedDesignKeys: [],
      }).trusted,
    ).toBe(false);

    const oversized = details.map((detail, index) =>
      index === 0 ? { ...detail, bytes: MAX_ART_BYTES + 1 } : detail,
    );
    expect(
      evaluateCatalogQa(validV5Report({ rendersDetail: oversized }), {
        failedDesignKeys: [],
      }).trusted,
    ).toBe(false);
  });

  it("reprova a família nova quando os detalhes excedem 400 KiB ou a área vazia", () => {
    const phaseADesign = candidate.find((design) =>
      PHASE_A_DESIGN_FAMILY_IDS.includes(design.layoutId),
    )!;
    const oversized = evaluateCatalogQa(
      validV5Report({}, (details) =>
        details.map((detail) =>
          detail.designKey === phaseADesign.key
            ? { ...detail, bytes: MAX_ART_BYTES + 1 }
            : detail,
        ),
      ),
      { failedDesignKeys: [] },
    );
    expect(oversized.trusted).toBe(false);

    const crowded = evaluateCatalogQa(
      validV5Report({}, (details, profile) =>
        profile === "full"
          ? details.map((detail) =>
              detail.designKey === phaseADesign.key && detail.format === "story"
                ? {
                    ...detail,
                    emptyAreaRatio: MAX_EMPTY_AREA_RATIO_BY_FORMAT.story + 0.01,
                  }
                : detail,
            )
          : details,
      ),
      { failedDesignKeys: [] },
    );
    expect(crowded.trusted).toBe(false);
  });

  it("recusa mosaico ou área vazia fora da calibração vigente", () => {
    expect(
      evaluateCatalogQa(
        validV5Report({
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

    const base = emptyAreaSnapshot();
    expect(
      evaluateCatalogQa(
        validV5Report({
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
  });

  it("recusa SHA duplicado ou agregado de arte acima do teto", () => {
    expect(
      evaluateCatalogQa(validV5Report({ uniqueSha256: EXPECTED_RENDER_COUNT - 1 }), {
        failedDesignKeys: [],
      }).trusted,
    ).toBe(false);
    expect(
      evaluateCatalogQa(validV5Report({ maxBytes: MAX_ART_BYTES + 1 }), {
        failedDesignKeys: [],
      }).trusted,
    ).toBe(false);
  });

  it("recusa cenários de capacidade e de foto opcional incompletos ou adulterados", () => {
    const scenarios = validV5Report().serviceCapacityDetail as Detail[];
    expect(
      evaluateCatalogQa(
        validV5Report({ serviceCapacityDetail: scenarios.slice(1) }),
        { failedDesignKeys: [] },
      ).trusted,
    ).toBe(false);

    const lying = scenarios.map((scenario, index) =>
      index === 0
        ? { ...scenario, renderedServices: Number(scenario.requestedServices) - 1 }
        : scenario,
    );
    expect(
      evaluateCatalogQa(validV5Report({ serviceCapacityDetail: lying }), {
        failedDesignKeys: [],
      }).trusted,
    ).toBe(false);

    const photos = validV5Report().optionalPhotoDetail as Detail[];
    const noPhoto = photos.map((photo, index) =>
      index === 0 ? { ...photo, photoApplied: false } : photo,
    );
    expect(
      evaluateCatalogQa(validV5Report({ optionalPhotoDetail: noPhoto }), {
        failedDesignKeys: [],
      }).trusted,
    ).toBe(false);
  });

  it("aceita alerta de folga pequena sem reprovar o design", () => {
    const result = evaluateCatalogQa(
      validV5Report({ warnings: [validWarning()] }),
      { failedDesignKeys: [] },
    );
    expect(result.trusted).toBe(true);
    expect(result.failed.size).toBe(0);
  });

  it("aceita defeito legado apenas como warning informativo", () => {
    const warning = {
      code: "legacy-cohort",
      designKey: "barbershop-ouro-escuro",
      segment: "BARBERSHOP",
      family: "ouro-escuro",
      format: "square",
      profile: "full",
      originalCode: "geometry",
      message: "fixture legado",
    };
    const result = evaluateCatalogQa(
      validV5Report({ warnings: [warning] }),
      { failedDesignKeys: [] },
    );
    expect(result.trusted).toBe(true);
  });

  it("recusa alerta estruturalmente inválido ou duplicado", () => {
    expect(
      evaluateCatalogQa(validV5Report({ warnings: [validWarning(), validWarning()] }), {
        failedDesignKeys: [],
      }).trusted,
    ).toBe(false);
    expect(
      evaluateCatalogQa(
        validV5Report({
          warnings: [validWarning({ profileDescription: EMPTY_AREA_PROFILE })],
        }),
        { failedDesignKeys: [] },
      ).trusted,
    ).toBe(false);
    expect(
      evaluateCatalogQa(
        validV5Report({
          warnings: [validWarning({ advertisingRestricted: false })],
        }),
        { failedDesignKeys: [] },
      ).trusted,
    ).toBe(false);
    expect(
      evaluateCatalogQa(
        validV5Report({
          warnings: [
            {
              code: "legacy-cohort",
              designKey: "barbershop-grade-modular",
              segment: "BARBERSHOP",
              family: "grade-modular",
              format: "square",
              profile: "full",
              originalCode: "geometry",
              message: "família nova não pode virar warning legado",
            },
          ],
        }),
        { failedDesignKeys: [] },
      ).trusted,
    ).toBe(false);
  });

  it("aceita falhas coerentes e mantém somente os designs reprovados em draft", () => {
    const phaseADesign = candidate.find((design) =>
      PHASE_A_DESIGN_FAMILY_IDS.includes(design.layoutId),
    )!;
    const result = evaluateCatalogQa(
      validV5Report({
        failures: [phaseAFailure(phaseADesign.key)],
        failedDesignKeys: [phaseADesign.key],
      }),
      { failedDesignKeys: [phaseADesign.key] },
    );
    expect(result.trusted).toBe(true);
    expect([...result.failed]).toEqual([phaseADesign.key]);
  });

  it("recusa defeito legado convertido em falha", () => {
    const result = evaluateCatalogQa(
      validV5Report({
        failures: [phaseAFailure("barbershop-ouro-escuro")],
        failedDesignKeys: ["barbershop-ouro-escuro"],
      }),
      { failedDesignKeys: ["barbershop-ouro-escuro"] },
    );
    expect(result.trusted).toBe(false);
  });

  it("recusa relatório e arquivo de falhas divergentes", () => {
    const phaseADesign = candidate.find((design) =>
      PHASE_A_DESIGN_FAMILY_IDS.includes(design.layoutId),
    )!;
    const result = evaluateCatalogQa(
      validV5Report({
        failures: [phaseAFailure(phaseADesign.key)],
        failedDesignKeys: [phaseADesign.key],
      }),
      { failedDesignKeys: [] },
    );
    expect(result.trusted).toBe(false);
    expect(result.failed.size).toBe(0);
  });

  it("mantém as descrições dos dois perfis explícitas no contrato", () => {
    expect(FULL_EMPTY_AREA_PROFILE).toContain("full");
    expect(FULL_RESTRICTED_EMPTY_AREA_PROFILE).toContain("no-promotion");
    expect(EMPTY_AREA_PROFILE).toContain("realistic");
    expect(RESTRICTED_EMPTY_AREA_PROFILE).toContain("no-promotion");
  });
});
