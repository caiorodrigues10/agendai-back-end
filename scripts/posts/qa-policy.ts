import { createHash } from "node:crypto";
import {
  DESIGN_SEGMENTS,
  DESIGN_FORMAT_DIMS,
  type DesignFormat,
  type DesignSegment,
} from "../../src/modules/posts/templates/_design/spec";
import {
  buildCatalogCandidate,
  catalogCandidateFingerprint,
  catalogCandidateInventory,
  type CatalogCandidate,
} from "../../src/modules/posts/templates/_design/catalogPlan";
import {
  LEGACY_DESIGN_FAMILY_COUNT,
  PHASE_A_DESIGN_FAMILY_IDS,
} from "../../src/modules/posts/templates/_design/families";
import {
  compareLegacyBaseline,
  LEGACY_BASELINE_FIXTURE,
  LEGACY_BASELINE_SOURCE_REPORT_SHA256,
  LEGACY_BASELINE_TUPLE_SHA256,
  type LegacyBaselineRenderHash,
} from "../../src/modules/posts/templates/_design/qa/design-baseline";
import { computeRenderImplementationFingerprint } from "../../src/modules/posts/templates/_design/qa/renderFingerprint";
import { isAdvertisingRestricted } from "../../src/shared/segments/advertising";
import {
  STOCK_MOSAIC_LUMINANCE_THRESHOLD,
  STOCK_MOSAIC_MAX_NEIGHBOR_RATIO,
} from "./stock-assets";

/** Catálogo legado preservado: 10 famílias × 23 segmentos. */
export const LEGACY_DESIGN_COUNT = 230;
/** Lote A: 4 famílias × 23 segmentos. */
export const RICH_FAMILY_COUNT = 4;
export const PHASE_A_DESIGN_COUNT = RICH_FAMILY_COUNT * 23;
export const EXPECTED_DESIGN_COUNT = LEGACY_DESIGN_COUNT + PHASE_A_DESIGN_COUNT;
export const DESIGN_FORMAT_COUNT = 3;
export const EXPECTED_RENDER_COUNT = EXPECTED_DESIGN_COUNT * DESIGN_FORMAT_COUNT;
export const EXPECTED_LEGACY_RENDER_COUNT = LEGACY_DESIGN_COUNT * DESIGN_FORMAT_COUNT;
export const EXPECTED_PHASE_A_RENDER_COUNT = PHASE_A_DESIGN_COUNT * DESIGN_FORMAT_COUNT;

/** Versão do relatório/QA do lote A; o v4 continua aceito só como baseline legado. */
export const QA_REPORT_VERSION = 5;
export const LEGACY_QA_REPORT_VERSION = 4;

/** Distância mínima entre duas famílias no mesmo segmento/formato. */
export const MIN_SAME_SEGMENT_FORMAT_HAMMING = 10;

/** Folga máxima, em pontos percentuais, para gerar alerta sem reprovar. */
export const EMPTY_AREA_WARNING_SLACK_PERCENTAGE_POINTS = 3;

/** Perfis de composição submetidos ao gate de área vertical. */
export const EMPTY_AREA_PROFILE_IDS = ["full", "realistic"] as const;

/** Teto de bytes da arte final por render (400 KiB). */
export const MAX_ART_BYTES = 400 * 1024;

/**
 * Teto da altura sem elemento de conteúdo nos dois perfis do QA.
 *
 * A métrica é a fração das linhas verticais do canvas sem nenhum bloco de
 * conteúdo do dono. Os limites foram calibrados com `ouro-escuro` e
 * `foto-cheia-cartao` e arredondados para cima em passos de 5%, mantendo
 * margem para as demais famílias já aprovadas.
 */
export const MAX_EMPTY_AREA_RATIO_BY_FORMAT = {
  square: 0.55,
  portrait: 0.6,
  story: 0.65,
} as const;

/** Máximos observados nas duas famílias de referência, por perfil. */
export const REFERENCE_EMPTY_AREA_MAX_BY_PROFILE = {
  full: {
    square: 0.385,
    portrait: 0.406,
    story: 0.406,
  },
  realistic: {
    square: 0.409,
    portrait: 0.489,
    story: 0.59,
  },
} as const;

/** Descrições dos contextos efetivamente renderizados em cada perfil. */
export const FULL_EMPTY_AREA_PROFILE = "full-8-services-promotion-when-allowed-qr" as const;
export const FULL_RESTRICTED_EMPTY_AREA_PROFILE = "full-8-services-no-promotion-qr" as const;
export const EMPTY_AREA_PROFILE = "realistic-4-services-promotion-when-allowed" as const;
export const RESTRICTED_EMPTY_AREA_PROFILE = "realistic-4-services-no-promotion" as const;

export type DesignFormatKey = keyof typeof MAX_EMPTY_AREA_RATIO_BY_FORMAT;

export type QaRenderDetailSnapshot = {
  designKey?: unknown;
  designVersion?: unknown;
  family?: unknown;
  segment?: unknown;
  format?: unknown;
  profile?: unknown;
  width?: unknown;
  height?: unknown;
  bytes?: unknown;
  mimeType?: unknown;
  sha256?: unknown;
  dHash?: unknown;
  emptyAreaRatio?: unknown;
};

export type QaServiceCapacityDetailSnapshot = {
  designKey?: unknown;
  designVersion?: unknown;
  family?: unknown;
  segment?: unknown;
  format?: unknown;
  requestedServices?: unknown;
  renderedServices?: unknown;
  hasServicesBox?: unknown;
  geometryValid?: unknown;
};

export type QaOptionalPhotoDetailSnapshot = {
  designKey?: unknown;
  designVersion?: unknown;
  family?: unknown;
  segment?: unknown;
  format?: unknown;
  photoApplied?: unknown;
  width?: unknown;
  height?: unknown;
  bytes?: unknown;
  mimeType?: unknown;
  sha256?: unknown;
  geometryValid?: unknown;
};

export type QaReviewPackFileSnapshot = {
  file?: unknown;
  sha256?: unknown;
  bytes?: unknown;
};

export type QaReportSnapshot = {
  qaVersion?: unknown;
  scope?: unknown;
  catalogCandidateSha256?: unknown;
  catalogInventorySha256?: unknown;
  renderImplementation?: {
    version?: unknown;
    sha256?: unknown;
    fileCount?: unknown;
    node?: unknown;
    platform?: unknown;
  };
  expectedRenders?: unknown;
  renders?: unknown;
  expectedRealisticRenders?: unknown;
  realisticRenders?: unknown;
  minRequiredDHashHamming?: unknown;
  minDHashHammingWithinSegmentAndFormat?: unknown;
  realisticMinDHashHammingWithinSegmentAndFormat?: unknown;
  minDHashHammingGlobal?: unknown;
  uniqueDHash?: unknown;
  realisticUniqueDHash?: unknown;
  uniqueSha256?: unknown;
  realisticUniqueSha256?: unknown;
  maxBytes?: unknown;
  realisticMaxBytes?: unknown;
  totalBytes?: unknown;
  realisticTotalBytes?: unknown;
  failures?: unknown;
  failedDesignKeys?: unknown;
  warnings?: unknown;
  rendersDetail?: unknown;
  realisticRendersDetail?: unknown;
  serviceCapacityDetail?: unknown;
  optionalPhotoDetail?: unknown;
  contactSheets?: unknown;
  reviewPack?: { files?: unknown };
  gates?: {
    expectedRenders?: unknown;
    minStockAssets?: unknown;
    dHashHamming?: unknown;
    maxArtBytes?: unknown;
  };
  checks?: {
    ownerOnly?: unknown;
    contrast?: unknown;
    geometry?: unknown;
    realisticProfile?: unknown;
    emptyArea?: unknown;
    determinism?: unknown;
    serviceCapacity?: unknown;
    optionalPhoto?: unknown;
    restrictedGate?: unknown;
  };
  stockMosaic?: {
    maxNeighborRatio?: unknown;
    averageNeighborRatio?: unknown;
    luminanceThreshold?: unknown;
    maxAllowedNeighborRatio?: unknown;
  };
  emptyArea?: {
    profiles?: unknown;
    evaluation?: unknown;
    maxObservedByFormat?: Record<string, unknown>;
    limitsByFormat?: Record<string, unknown>;
    referenceMaxByFormat?: Record<string, unknown>;
    warningThresholdPercentagePoints?: unknown;
  };
  legacyBaseline?: {
    reportSha256?: unknown;
    tupleSha256?: unknown;
    expectedLegacyHashes?: unknown;
    matchedLegacyHashes?: unknown;
    expectedLegacyRenders?: unknown;
    matchedLegacyRenders?: unknown;
    expectedLegacyRealisticRenders?: unknown;
    matchedLegacyRealisticRenders?: unknown;
    mismatches?: unknown;
  };
  restrictedDesigns?: unknown;
  restrictedFullRenders?: unknown;
  restrictedRealisticRenders?: unknown;
  restrictedRenders?: unknown;
};

export type QaFailureSnapshot = {
  failedDesignKeys?: unknown;
};

export type CatalogQaDecision = {
  /** O relatório é confiável para a cobertura declarada. */
  trusted: boolean;
  failed: Set<string>;
  /** `full` cobre todo o catálogo; `legacy` cobre apenas as 230 chaves antigas. */
  coverage: "full" | "legacy" | "none";
  reason?: string;
};

type ValidatedRenderDetail = {
  designKey: string;
  designVersion: number;
  family: string;
  segment: DesignSegment;
  format: DesignFormat;
  profile: "full" | "realistic";
  width: number;
  height: number;
  bytes: number;
  mimeType: string;
  sha256: string;
  dHash: string;
  emptyAreaRatio: number;
};

function finiteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function integer(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value);
}

function positiveInteger(value: unknown): value is number {
  return integer(value) && value > 0;
}

function invalid(reason: string): CatalogQaDecision {
  return { trusted: false, failed: new Set(), coverage: "none", reason };
}

function isPhaseAFamily(family: string): boolean {
  return PHASE_A_DESIGN_FAMILY_IDS.includes(family);
}

function expectedMimeType(photoTreatment: string): "image/png" | "image/jpeg" {
  return photoTreatment === "none" || photoTreatment === "optional"
    ? "image/png"
    : "image/jpeg";
}

function hamming(left: string, right: string): number {
  let distance = 0;
  for (let index = 0; index < left.length; index += 1) {
    const leftBit = Number.parseInt(left[index]!, 16);
    const rightBit = Number.parseInt(right[index]!, 16);
    distance += ((leftBit ^ rightBit) & 0xf).toString(2).split("1").length - 1;
  }
  return distance;
}

function nearlyEqual(left: number, right: number, epsilon = 0.000_001): boolean {
  return Math.abs(left - right) <= epsilon;
}

function isValidEmptyAreaWarning(
  value: unknown,
  designsByKey: ReadonlyMap<string, CatalogCandidate>,
): boolean {
  if (!value || typeof value !== "object") return false;
  const warning = value as Record<string, unknown>;
  const format = warning.format;
  const segment = warning.segment;
  const family = warning.family;
  const profile = warning.profile;
  if (
    warning.code !== "empty-area-slack" ||
    typeof warning.designKey !== "string" ||
    !warning.designKey ||
    typeof segment !== "string" ||
    !(DESIGN_SEGMENTS as readonly string[]).includes(segment) ||
    typeof family !== "string" ||
    !family ||
    warning.designKey !== `${segment.toLowerCase().replaceAll("_", "-")}-${family}` ||
    typeof format !== "string" ||
    !(format in MAX_EMPTY_AREA_RATIO_BY_FORMAT) ||
    (profile !== "full" && profile !== "realistic") ||
    typeof warning.profileDescription !== "string" ||
    typeof warning.advertisingRestricted !== "boolean" ||
    warning.advertisingRestricted !==
      isAdvertisingRestricted(segment as Parameters<typeof isAdvertisingRestricted>[0]) ||
    !finiteNumber(warning.emptyAreaRatio) ||
    warning.emptyAreaRatio < 0 ||
    warning.emptyAreaRatio > 1 ||
    !finiteNumber(warning.limitRatio) ||
    warning.limitRatio !== MAX_EMPTY_AREA_RATIO_BY_FORMAT[format as DesignFormatKey] ||
    !finiteNumber(warning.slackPercentagePoints) ||
    warning.slackPercentagePoints < 0 ||
    warning.slackPercentagePoints >= EMPTY_AREA_WARNING_SLACK_PERCENTAGE_POINTS ||
    warning.emptyAreaRatio > warning.limitRatio
  ) {
    return false;
  }
  const design = designsByKey.get(warning.designKey);
  if (
    !design ||
    design.layoutId !== family ||
    design.segments[0] !== segment ||
    !(design.capabilities?.formats ?? ["square", "portrait", "story"]).includes(
      format as DesignFormat,
    )
  ) {
    return false;
  }
  const expectedDescription =
    profile === "full"
      ? warning.advertisingRestricted
        ? FULL_RESTRICTED_EMPTY_AREA_PROFILE
        : FULL_EMPTY_AREA_PROFILE
      : warning.advertisingRestricted
        ? RESTRICTED_EMPTY_AREA_PROFILE
        : EMPTY_AREA_PROFILE;
  if (warning.profileDescription !== expectedDescription) return false;
  const expectedSlack = (warning.limitRatio - warning.emptyAreaRatio) * 100;
  return Math.abs(expectedSlack - warning.slackPercentagePoints) <= 0.02;
}

function isValidLegacyCohortWarning(
  value: unknown,
  designsByKey: ReadonlyMap<string, CatalogCandidate>,
): boolean {
  if (!value || typeof value !== "object") return false;
  const warning = value as Record<string, unknown>;
  if (
    warning.code !== "legacy-cohort" ||
    typeof warning.designKey !== "string" ||
    !warning.designKey ||
    typeof warning.segment !== "string" ||
    !(DESIGN_SEGMENTS as readonly string[]).includes(warning.segment) ||
    typeof warning.family !== "string" ||
    !warning.family ||
    typeof warning.format !== "string" ||
    !(warning.format in DESIGN_FORMAT_DIMS) ||
    typeof warning.profile !== "string" ||
    ![
      "minimal",
      "full",
      "realistic",
      "service-capacity",
      "optional-photo",
    ].includes(warning.profile) ||
    typeof warning.originalCode !== "string" ||
    !warning.originalCode ||
    typeof warning.message !== "string" ||
    !warning.message
  ) {
    return false;
  }
  const design = designsByKey.get(warning.designKey);
  return Boolean(
    design &&
      !isPhaseAFamily(design.layoutId) &&
      design.layoutId === warning.family &&
      design.segments[0] === warning.segment,
  );
}

function isValidQaWarning(
  value: unknown,
  designsByKey: ReadonlyMap<string, CatalogCandidate>,
): boolean {
  if (!value || typeof value !== "object") return false;
  const code = (value as Record<string, unknown>).code;
  if (code === "empty-area-slack") {
    return isValidEmptyAreaWarning(value, designsByKey);
  }
  if (code === "legacy-cohort") {
    return isValidLegacyCohortWarning(value, designsByKey);
  }
  return false;
}

function validateRenderDetails(
  value: unknown,
  expectedDesigns: readonly CatalogCandidate[],
  expectedProfile: "full" | "realistic",
): ValidatedRenderDetail[] | null {
  if (!Array.isArray(value)) return null;
  const designsByKey = new Map(expectedDesigns.map((design) => [design.key, design]));
  const expectedKeys = new Set<string>();
  for (const design of expectedDesigns) {
    for (const format of design.capabilities?.formats ?? [
      "square",
      "portrait",
      "story",
    ]) {
      expectedKeys.add(`${design.key}|${format}|${expectedProfile}`);
    }
  }
  if (value.length !== expectedKeys.size) return null;

  const keys = new Set<string>();
  const details: ValidatedRenderDetail[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") return null;
    const detail = entry as QaRenderDetailSnapshot;
    if (
      typeof detail.designKey !== "string" ||
      typeof detail.designVersion !== "number" ||
      typeof detail.family !== "string" ||
      typeof detail.segment !== "string" ||
      typeof detail.format !== "string" ||
      !(detail.format in DESIGN_FORMAT_DIMS) ||
      detail.profile !== expectedProfile ||
      !positiveInteger(detail.width) ||
      !positiveInteger(detail.height) ||
      !positiveInteger(detail.bytes) ||
      typeof detail.mimeType !== "string" ||
      typeof detail.sha256 !== "string" ||
      !/^[0-9a-f]{64}$/.test(detail.sha256) ||
      typeof detail.dHash !== "string" ||
      !/^[0-9a-f]{16}$/.test(detail.dHash) ||
      !finiteNumber(detail.emptyAreaRatio) ||
      detail.emptyAreaRatio < 0 ||
      detail.emptyAreaRatio > 1
    ) {
      return null;
    }
    const design = designsByKey.get(detail.designKey);
    if (!design) return null;
    const format = detail.format as DesignFormat;
    if (
      detail.designVersion !== design.version ||
      detail.family !== design.layoutId ||
      detail.segment !== design.segments[0] ||
      !(design.capabilities?.formats ?? ["square", "portrait", "story"]).includes(format)
    ) {
      return null;
    }
    const dimensions = DESIGN_FORMAT_DIMS[format];
    if (
      detail.width !== dimensions.w ||
      detail.height !== dimensions.h ||
      detail.mimeType !== expectedMimeType(design.variant.photoTreatment)
    ) {
      return null;
    }
    const key = `${detail.designKey}|${format}|${expectedProfile}`;
    if (!expectedKeys.has(key) || keys.has(key)) return null;
    keys.add(key);
    details.push({
      designKey: detail.designKey,
      designVersion: detail.designVersion,
      family: detail.family,
      segment: detail.segment as DesignSegment,
      format,
      profile: expectedProfile,
      width: detail.width,
      height: detail.height,
      bytes: detail.bytes,
      mimeType: detail.mimeType,
      sha256: detail.sha256,
      dHash: detail.dHash,
      emptyAreaRatio: detail.emptyAreaRatio,
    });
  }
  return details;
}

function validateLegacyV4Details(
  value: unknown,
  expectedDesigns: readonly CatalogCandidate[],
  expectedProfile: "full" | "realistic",
): LegacyBaselineRenderHash[] | null {
  if (!Array.isArray(value)) return null;
  const expectedKeys = new Set<string>();
  for (const design of expectedDesigns) {
    for (const format of ["square", "portrait", "story"] as const) {
      expectedKeys.add(`${design.key}|${format}|${expectedProfile}`);
    }
  }
  if (value.length !== expectedKeys.size) return null;
  const keys = new Set<string>();
  const details: LegacyBaselineRenderHash[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") return null;
    const detail = entry as QaRenderDetailSnapshot;
    if (
      typeof detail.designKey !== "string" ||
      typeof detail.format !== "string" ||
      !(detail.format in DESIGN_FORMAT_DIMS) ||
      detail.profile !== expectedProfile ||
      typeof detail.sha256 !== "string" ||
      !/^[0-9a-f]{64}$/.test(detail.sha256)
    ) {
      return null;
    }
    const key = `${detail.designKey}|${detail.format}|${expectedProfile}`;
    if (!expectedKeys.has(key) || keys.has(key)) return null;
    keys.add(key);
    details.push({
      designKey: detail.designKey,
      format: detail.format as DesignFormat,
      profile: expectedProfile,
      sha256: detail.sha256,
    });
  }
  return details;
}

function renderHashes(details: readonly ValidatedRenderDetail[]): LegacyBaselineRenderHash[] {
  return details.map((detail) => ({
    designKey: detail.designKey,
    format: detail.format,
    profile: detail.profile,
    sha256: detail.sha256,
  }));
}

function minimumHamming(
  details: readonly ValidatedRenderDetail[],
): { sameSegmentFormat: number; global: number } {
  const groups = new Map<string, ValidatedRenderDetail[]>();
  for (const detail of details) {
    const key = `${detail.segment}|${detail.format}`;
    const group = groups.get(key) ?? [];
    group.push(detail);
    groups.set(key, group);
  }
  let sameSegmentFormat = 64;
  for (const group of groups.values()) {
    for (let left = 0; left < group.length; left += 1) {
      for (let right = left + 1; right < group.length; right += 1) {
        sameSegmentFormat = Math.min(
          sameSegmentFormat,
          hamming(group[left]!.dHash, group[right]!.dHash),
        );
      }
    }
  }
  let global = 64;
  for (let left = 0; left < details.length; left += 1) {
    for (let right = left + 1; right < details.length; right += 1) {
      global = Math.min(global, hamming(details[left]!.dHash, details[right]!.dHash));
    }
  }
  return { sameSegmentFormat, global };
}

function maxEmptyArea(
  details: readonly ValidatedRenderDetail[],
  referenceOnly = false,
): Record<"full" | "realistic", Record<DesignFormatKey, number>> {
  const result: Record<"full" | "realistic", Record<DesignFormatKey, number>> = {
    full: { square: 0, portrait: 0, story: 0 },
    realistic: { square: 0, portrait: 0, story: 0 },
  };
  for (const detail of details) {
    if (referenceOnly && !["ouro-escuro", "foto-cheia-cartao"].includes(detail.family)) {
      continue;
    }
    result[detail.profile][detail.format] = Math.max(
      result[detail.profile][detail.format],
      detail.emptyAreaRatio,
    );
  }
  return result;
}

function validateReviewPack(
  report: QaReportSnapshot,
): boolean {
  if (!Array.isArray(report.contactSheets)) return false;
  if (!report.contactSheets.length || report.contactSheets.length > 8) return false;
  if (!report.contactSheets.every((file) => typeof file === "string")) return false;
  const files = report.reviewPack?.files;
  if (!Array.isArray(files) || files.length !== report.contactSheets.length) return false;
  const paths = new Set<string>();
  for (const value of files) {
    if (!value || typeof value !== "object") return false;
    const file = value as QaReviewPackFileSnapshot;
    if (
      typeof file.file !== "string" ||
      !file.file.startsWith("tmp/review-pack-A/") ||
      paths.has(file.file) ||
      typeof file.sha256 !== "string" ||
      !/^[0-9a-f]{64}$/.test(file.sha256) ||
      !positiveInteger(file.bytes)
    ) {
      return false;
    }
    paths.add(file.file);
  }
  return report.contactSheets.every((file) => paths.has(file as string));
}

/**
 * Avalia o resultado do QA completo sem promover nada por omissão.
 *
 * - QA v5 com scope `ALL`: 966 renders por perfil, comparação byte a byte
 *   dos 690 + 690 hashes legados e fingerprint do renderer vigente;
 * - QA v4 com scope `ALL`: os mesmos hashes legados contra o baseline
 *   rastreável; serve para preservar o catálogo antigo, mas nunca ativa o
 *   lote A;
 * - qualquer outro relatório: cobertura `none` e catálogo fail-closed.
 */
export function evaluateCatalogQa(
  report: QaReportSnapshot,
  failedFile: QaFailureSnapshot,
): CatalogQaDecision {
  const isFull = report.qaVersion === QA_REPORT_VERSION;
  const isLegacy = report.qaVersion === LEGACY_QA_REPORT_VERSION;
  if (!isFull && !isLegacy) {
    return invalid("Relatório de QA com versão desconhecida");
  }

  const candidate = buildCatalogCandidate();
  const expectedDesigns = isFull ? candidate : candidate.slice(0, LEGACY_DESIGN_COUNT);
  const designsByKey = new Map(candidate.map((design) => [design.key, design]));
  const expectedCount = isFull ? EXPECTED_RENDER_COUNT : EXPECTED_LEGACY_RENDER_COUNT;
  const expectedCandidateSha256 = catalogCandidateFingerprint(candidate);
  const expectedInventorySha256 = createHash("sha256")
    .update(JSON.stringify(catalogCandidateInventory(candidate)))
    .digest("hex");

  if (
    report.scope !== "ALL" ||
    report.expectedRenders !== expectedCount ||
    report.renders !== expectedCount ||
    report.expectedRealisticRenders !== expectedCount ||
    report.realisticRenders !== expectedCount ||
    report.minRequiredDHashHamming !== MIN_SAME_SEGMENT_FORMAT_HAMMING ||
    report.gates?.expectedRenders !== expectedCount ||
    report.gates?.minStockAssets !== 69 ||
    !Array.isArray(report.failures) ||
    !Array.isArray(report.failedDesignKeys) ||
    !Array.isArray(report.warnings) ||
    !Array.isArray(failedFile.failedDesignKeys)
  ) {
    return invalid(
      "Relatório de QA inválido, incompleto, com arte acima do teto ou gerado com outro gate",
    );
  }

  if (isFull) {
    const currentImplementation = computeRenderImplementationFingerprint();
    if (
      report.catalogCandidateSha256 !== expectedCandidateSha256 ||
      report.catalogInventorySha256 !== expectedInventorySha256 ||
      !report.renderImplementation ||
      report.renderImplementation.version !== currentImplementation.version ||
      report.renderImplementation.sha256 !== currentImplementation.sha256 ||
      report.renderImplementation.fileCount !== currentImplementation.fileCount ||
      report.renderImplementation.node !== currentImplementation.node ||
      report.renderImplementation.platform !== currentImplementation.platform ||
      !validateReviewPack(report)
    ) {
      return invalid(
        "Fingerprint do catálogo, renderer ou review pack divergente do artefato vigente",
      );
    }
  }

  let fullDetails: ValidatedRenderDetail[];
  let realisticDetails: ValidatedRenderDetail[];
  if (isFull) {
    const validatedFull = validateRenderDetails(
      report.rendersDetail,
      expectedDesigns,
      "full",
    );
    const validatedRealistic = validateRenderDetails(
      report.realisticRendersDetail,
      expectedDesigns,
      "realistic",
    );
    if (!validatedFull || !validatedRealistic) {
      return invalid("Detalhes completos dos renders ausentes ou inválidos");
    }
    fullDetails = validatedFull;
    realisticDetails = validatedRealistic;
  } else {
    const validatedFull = validateLegacyV4Details(
      report.rendersDetail,
      expectedDesigns,
      "full",
    );
    const validatedRealistic = validateLegacyV4Details(
      report.realisticRendersDetail,
      expectedDesigns,
      "realistic",
    );
    if (!validatedFull || !validatedRealistic) {
      return invalid("Detalhes do QA v4 legado ausentes ou inválidos");
    }
    fullDetails = [];
    realisticDetails = [];
  }

  try {
    const comparison = compareLegacyBaseline(
      LEGACY_BASELINE_FIXTURE,
      isFull
        ? renderHashes([...fullDetails, ...realisticDetails])
        : [
            ...validateLegacyV4Details(report.rendersDetail, expectedDesigns, "full")!,
            ...validateLegacyV4Details(
              report.realisticRendersDetail,
              expectedDesigns,
              "realistic",
            )!,
          ],
    );
    if (
      comparison.mismatches.length !== 0 ||
      comparison.matchedLegacyHashes !== EXPECTED_LEGACY_RENDER_COUNT * 2
    ) {
      return invalid("Hashes legados divergentes do baseline rastreável");
    }
  } catch (error) {
    return invalid(
      `Baseline legado não pôde ser recalculado: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  if (isFull) {
    const baseline = report.legacyBaseline;
    if (
      !baseline ||
      baseline.reportSha256 !== LEGACY_BASELINE_SOURCE_REPORT_SHA256 ||
      baseline.tupleSha256 !== LEGACY_BASELINE_TUPLE_SHA256 ||
      baseline.expectedLegacyHashes !== EXPECTED_LEGACY_RENDER_COUNT * 2 ||
      baseline.matchedLegacyHashes !== EXPECTED_LEGACY_RENDER_COUNT * 2 ||
      baseline.expectedLegacyRenders !== EXPECTED_LEGACY_RENDER_COUNT ||
      baseline.matchedLegacyRenders !== EXPECTED_LEGACY_RENDER_COUNT ||
      baseline.expectedLegacyRealisticRenders !== EXPECTED_LEGACY_RENDER_COUNT ||
      baseline.matchedLegacyRealisticRenders !== EXPECTED_LEGACY_RENDER_COUNT ||
      !Array.isArray(baseline.mismatches) ||
      baseline.mismatches.length !== 0
    ) {
      return invalid("Baseline legado ausente ou com divergência de hashes");
    }
  }

  const mosaic = report.stockMosaic;
  if (
    !mosaic ||
    !finiteNumber(mosaic.maxNeighborRatio) ||
    mosaic.maxNeighborRatio < 0 ||
    mosaic.maxNeighborRatio > STOCK_MOSAIC_MAX_NEIGHBOR_RATIO ||
    !finiteNumber(mosaic.averageNeighborRatio) ||
    mosaic.averageNeighborRatio < 0 ||
    mosaic.averageNeighborRatio > mosaic.maxNeighborRatio ||
    mosaic.luminanceThreshold !== STOCK_MOSAIC_LUMINANCE_THRESHOLD ||
    mosaic.maxAllowedNeighborRatio !== STOCK_MOSAIC_MAX_NEIGHBOR_RATIO
  ) {
    return invalid("Preflight de mosaico ausente ou fora da calibração vigente");
  }

  const warningRecords: Array<Record<string, unknown>> = [];
  const warningKeys = new Set<string>();
  for (const warning of report.warnings as unknown[]) {
    if (!isValidQaWarning(warning, designsByKey)) {
      return invalid("Relatório de QA contém alerta inválido");
    }
    const warningRecord = warning as Record<string, unknown>;
    const warningKey = [
      warningRecord.designKey,
      warningRecord.profile,
      warningRecord.format,
      warningRecord.code,
      warningRecord.originalCode ?? "",
      warningRecord.message ?? "",
    ].join("|");
    if (warningKeys.has(warningKey)) {
      return invalid("Relatório de QA contém alerta duplicado");
    }
    warningKeys.add(warningKey);
    warningRecords.push(warningRecord);
  }

  const reportFailed = new Set(
    report.failedDesignKeys.filter((key): key is string => typeof key === "string"),
  );
  const fileFailed = new Set(
    failedFile.failedDesignKeys.filter((key): key is string => typeof key === "string"),
  );
  if (
    reportFailed.size !== fileFailed.size ||
    [...reportFailed].some((key) => !fileFailed.has(key))
  ) {
    return invalid("Relatório de QA e arquivo de falhas não correspondem");
  }

  const failureKeys = new Set<string>();
  for (const failure of report.failures) {
    if (!failure || typeof failure !== "object") {
      return invalid("Relatório de QA contém falha sem chave de design");
    }
    const record = failure as Record<string, unknown>;
    const key = record.designKey;
    if (
      typeof key !== "string" ||
      !designsByKey.has(key) ||
      typeof record.format !== "string" ||
      !(record.format in DESIGN_FORMAT_DIMS) ||
      typeof record.code !== "string" ||
      !record.code ||
      typeof record.message !== "string" ||
      !record.message
    ) {
      return invalid("Relatório de QA contém falha sem chave de design");
    }
    const design = designsByKey.get(key)!;
    if (
      !isPhaseAFamily(design.layoutId) &&
      record.code !== "legacy-baseline-hash-mismatch"
    ) {
      return invalid("Defeito legado foi convertido em falha em vez de warning");
    }
    failureKeys.add(key);
  }
  if (
    failureKeys.size !== reportFailed.size ||
    [...reportFailed].some((key) => !failureKeys.has(key))
  ) {
    return invalid("Lista de designs reprovados não corresponde às falhas do relatório");
  }

  if (!isFull) {
    return {
      trusted: true,
      failed: reportFailed,
      coverage: "legacy",
    };
  }

  const policyFailed = new Set<string>();
  const hasFailure = (designKey: string): boolean => reportFailed.has(designKey);
  const hasLegacyWarning = (designKey: string): boolean =>
    warningRecords.some(
      (warning) =>
        warning.code === "legacy-cohort" && warning.designKey === designKey,
    );

  const enforceCohortOutcome = (
    detail: ValidatedRenderDetail,
    issue: string,
  ): void => {
    if (isPhaseAFamily(detail.family)) {
      if (!hasFailure(detail.designKey)) {
        policyFailed.add(detail.designKey);
      }
    } else if (!hasLegacyWarning(detail.designKey)) {
      policyFailed.add(detail.designKey);
    }
    void issue;
  };

  // SHA-256: unicidade global é informativa; qualquer colisão que envolva uma
  // família nova é atribuída somente à nova e impede a anexação.
  for (const details of [fullDetails, realisticDetails]) {
    const ownersBySha = new Map<string, ValidatedRenderDetail[]>();
    for (const detail of details) {
      const owners = ownersBySha.get(detail.sha256) ?? [];
      owners.push(detail);
      ownersBySha.set(detail.sha256, owners);
    }
    for (const owners of ownersBySha.values()) {
      if (owners.length < 2) continue;
      for (const owner of owners) enforceCohortOutcome(owner, "sha256-duplicate");
    }
  }

  // dHash: o gate vale por segmento/formato. Uma distância baixa envolvendo o
  // lote A reprova somente as famílias novas envolvidas.
  for (const details of [fullDetails, realisticDetails]) {
    const groups = new Map<string, ValidatedRenderDetail[]>();
    for (const detail of details) {
      const key = `${detail.segment}|${detail.format}`;
      const group = groups.get(key) ?? [];
      group.push(detail);
      groups.set(key, group);
    }
    for (const group of groups.values()) {
      for (let left = 0; left < group.length; left += 1) {
        for (let right = left + 1; right < group.length; right += 1) {
          if (hamming(group[left]!.dHash, group[right]!.dHash) >= 10) continue;
          enforceCohortOutcome(group[left]!, "dhash-not-distinct");
          enforceCohortOutcome(group[right]!, "dhash-not-distinct");
        }
      }
    }
  }

  // Bytes e área vazia são recalculados dos detalhes, não aceitos por trust
  // no resumo. Defeitos legados permanecem warnings; o lote A reprova.
  for (const detail of [...fullDetails, ...realisticDetails]) {
    if (detail.bytes > MAX_ART_BYTES) enforceCohortOutcome(detail, "bytes");
    const limit = MAX_EMPTY_AREA_RATIO_BY_FORMAT[detail.format];
    if (detail.emptyAreaRatio > limit) {
      enforceCohortOutcome(detail, "empty-area");
    } else {
      const slack = (limit - detail.emptyAreaRatio) * 100;
      if (slack < EMPTY_AREA_WARNING_SLACK_PERCENTAGE_POINTS) {
        const hasSlackWarning = warningRecords.some(
          (warning) =>
            warning.code === "empty-area-slack" &&
            warning.designKey === detail.designKey &&
            warning.format === detail.format &&
            warning.profile === detail.profile &&
            finiteNumber(warning.emptyAreaRatio) &&
            nearlyEqual(
              warning.emptyAreaRatio,
              Number(detail.emptyAreaRatio.toFixed(6)),
            ),
        );
        if (!hasSlackWarning) policyFailed.add(detail.designKey);
      }
    }
  }

  const fullHamming = minimumHamming(fullDetails);
  const realisticHamming = minimumHamming(realisticDetails);
  const uniqueFullSha = new Set(fullDetails.map((detail) => detail.sha256)).size;
  const uniqueRealisticSha = new Set(realisticDetails.map((detail) => detail.sha256)).size;
  const uniqueFullDHash = new Set(fullDetails.map((detail) => detail.dHash)).size;
  const uniqueRealisticDHash = new Set(realisticDetails.map((detail) => detail.dHash)).size;
  const maxFullBytes = Math.max(...fullDetails.map((detail) => detail.bytes));
  const maxRealisticBytes = Math.max(...realisticDetails.map((detail) => detail.bytes));
  const totalFullBytes = fullDetails.reduce((sum, detail) => sum + detail.bytes, 0);
  const totalRealisticBytes = realisticDetails.reduce(
    (sum, detail) => sum + detail.bytes,
    0,
  );
  if (
    report.uniqueSha256 !== uniqueFullSha ||
    report.realisticUniqueSha256 !== uniqueRealisticSha ||
    report.uniqueDHash !== uniqueFullDHash ||
    report.realisticUniqueDHash !== uniqueRealisticDHash ||
    report.maxBytes !== maxFullBytes ||
    report.realisticMaxBytes !== maxRealisticBytes ||
    report.totalBytes !== totalFullBytes ||
    report.realisticTotalBytes !== totalRealisticBytes ||
    report.minDHashHammingWithinSegmentAndFormat !== fullHamming.sameSegmentFormat ||
    report.realisticMinDHashHammingWithinSegmentAndFormat !==
      realisticHamming.sameSegmentFormat ||
    report.minDHashHammingGlobal !== fullHamming.global
  ) {
    return invalid("Agregados do relatório divergem dos detalhes completos");
  }

  const observedEmptyArea = maxEmptyArea([...fullDetails, ...realisticDetails]);
  const referenceEmptyArea = maxEmptyArea(
    [...fullDetails, ...realisticDetails],
    true,
  );
  const emptyArea = report.emptyArea;
  const profiles = emptyArea?.profiles;
  if (
    !emptyArea ||
    !Array.isArray(profiles) ||
    profiles.length !== EMPTY_AREA_PROFILE_IDS.length ||
    !EMPTY_AREA_PROFILE_IDS.every((profile) => profiles.includes(profile)) ||
    emptyArea.evaluation !== "rendered-and-resolved" ||
    emptyArea.warningThresholdPercentagePoints !==
      EMPTY_AREA_WARNING_SLACK_PERCENTAGE_POINTS
  ) {
    return invalid("Gate de área vazia dos dois perfis ausente ou incompatível");
  }
  for (const profile of EMPTY_AREA_PROFILE_IDS) {
    const profileMaxima = emptyArea.maxObservedByFormat?.[profile];
    const profileReferences = emptyArea.referenceMaxByFormat?.[profile];
    if (
      !profileMaxima ||
      typeof profileMaxima !== "object" ||
      !profileReferences ||
      typeof profileReferences !== "object"
    ) {
      return invalid(`Máxima de área vazia ausente no perfil ${profile}`);
    }
    const maxima = profileMaxima as Record<string, unknown>;
    const references = profileReferences as Record<string, unknown>;
    for (const format of Object.keys(MAX_EMPTY_AREA_RATIO_BY_FORMAT) as DesignFormatKey[]) {
      const observed = maxima[format];
      const limit = emptyArea.limitsByFormat?.[format];
      const reference = references[format];
      if (
        !finiteNumber(observed) ||
        !nearlyEqual(observed, Number(observedEmptyArea[profile][format].toFixed(3))) ||
        !finiteNumber(limit) ||
        !finiteNumber(reference) ||
        !nearlyEqual(
          reference,
          Number(referenceEmptyArea[profile][format].toFixed(3)),
        ) ||
        limit !== MAX_EMPTY_AREA_RATIO_BY_FORMAT[format] ||
        reference > observed + 0.000_001 ||
        reference !== REFERENCE_EMPTY_AREA_MAX_BY_PROFILE[profile][format]
      ) {
        return invalid(`Área vazia fora do gate vigente em ${profile}/${format}`);
      }
    }
  }

  const phaseADesigns = candidate.filter((design) => isPhaseAFamily(design.layoutId));
  const expectedServiceScenarios = phaseADesigns.reduce(
    (sum, design) =>
      sum +
      design.capabilities!.formats.length *
        (design.capabilities!.serviceCapacity.max -
          design.capabilities!.serviceCapacity.min +
          1),
    0,
  );
  const expectedOptionalPhotoScenarios = phaseADesigns.reduce(
    (sum, design) => sum + design.capabilities!.formats.length,
    0,
  );
  if (
    report.checks?.realisticProfile !== EXPECTED_RENDER_COUNT ||
    report.checks?.emptyArea !== EXPECTED_RENDER_COUNT * 2 ||
    report.checks?.determinism !== EXPECTED_RENDER_COUNT ||
    report.checks?.serviceCapacity !== expectedServiceScenarios ||
    report.checks?.optionalPhoto !== expectedOptionalPhotoScenarios ||
    report.checks?.restrictedGate !== 84 ||
    report.gates?.dHashHamming !== MIN_SAME_SEGMENT_FORMAT_HAMMING ||
    report.gates?.maxArtBytes !== MAX_ART_BYTES
  ) {
    return invalid("Contadores de cobertura ou gates do relatório divergentes");
  }

  const serviceDetails = report.serviceCapacityDetail;
  if (!Array.isArray(serviceDetails) || serviceDetails.length !== expectedServiceScenarios) {
    return invalid("Cenários de capacidade de serviços ausentes ou incompletos");
  }
  const expectedServiceKeys = new Set<string>();
  for (const design of phaseADesigns) {
    for (const format of design.capabilities!.formats) {
      for (
        let count = design.capabilities!.serviceCapacity.min;
        count <= design.capabilities!.serviceCapacity.max;
        count += 1
      ) {
        expectedServiceKeys.add(`${design.key}|${format}|${count}`);
      }
    }
  }
  const seenServiceKeys = new Set<string>();
  for (const value of serviceDetails) {
    if (!value || typeof value !== "object") {
      return invalid("Cenário de capacidade de serviços inválido");
    }
    const detail = value as QaServiceCapacityDetailSnapshot;
    if (
      typeof detail.designKey !== "string" ||
      typeof detail.designVersion !== "number" ||
      typeof detail.family !== "string" ||
      typeof detail.segment !== "string" ||
      typeof detail.format !== "string" ||
      !integer(detail.requestedServices) ||
      !integer(detail.renderedServices) ||
      typeof detail.hasServicesBox !== "boolean" ||
      typeof detail.geometryValid !== "boolean"
    ) {
      return invalid("Cenário de capacidade de serviços inválido");
    }
    const design = designsByKey.get(detail.designKey);
    if (
      !design ||
      !isPhaseAFamily(design.layoutId) ||
      detail.designVersion !== design.version ||
      detail.family !== design.layoutId ||
      detail.segment !== design.segments[0] ||
      !design.capabilities?.formats.includes(detail.format as DesignFormat)
    ) {
      return invalid("Cenário de capacidade de serviços não pertence ao lote A");
    }
    const capacity = design.capabilities!.serviceCapacity;
    if (
      detail.requestedServices < capacity.min ||
      detail.requestedServices > capacity.max
    ) {
      return invalid("Contagem de serviços fora da capacidade declarada");
    }
    const key = `${detail.designKey}|${detail.format}|${detail.requestedServices}`;
    if (!expectedServiceKeys.has(key) || seenServiceKeys.has(key)) {
      return invalid("Cenário de capacidade de serviços duplicado ou inesperado");
    }
    seenServiceKeys.add(key);
    if (
      detail.renderedServices !== detail.requestedServices ||
      detail.hasServicesBox !== (detail.requestedServices > 0) ||
      !detail.geometryValid
    ) {
      policyFailed.add(detail.designKey);
    }
  }
  if (seenServiceKeys.size !== expectedServiceKeys.size) {
    return invalid("Cobertura incompleta dos cenários de capacidade de serviços");
  }

  const optionalPhotoDetails = report.optionalPhotoDetail;
  if (
    !Array.isArray(optionalPhotoDetails) ||
    optionalPhotoDetails.length !== expectedOptionalPhotoScenarios
  ) {
    return invalid("Cenários de foto opcional ausentes ou incompletos");
  }
  const expectedOptionalPhotoKeys = new Set<string>();
  for (const design of phaseADesigns) {
    for (const format of design.capabilities!.formats) {
      expectedOptionalPhotoKeys.add(`${design.key}|${format}`);
    }
  }
  const seenOptionalPhotoKeys = new Set<string>();
  for (const value of optionalPhotoDetails) {
    if (!value || typeof value !== "object") {
      return invalid("Cenário de foto opcional inválido");
    }
    const detail = value as QaOptionalPhotoDetailSnapshot;
    if (
      typeof detail.designKey !== "string" ||
      typeof detail.designVersion !== "number" ||
      typeof detail.family !== "string" ||
      typeof detail.segment !== "string" ||
      typeof detail.format !== "string" ||
      typeof detail.photoApplied !== "boolean" ||
      !positiveInteger(detail.width) ||
      !positiveInteger(detail.height) ||
      !positiveInteger(detail.bytes) ||
      typeof detail.mimeType !== "string" ||
      typeof detail.sha256 !== "string" ||
      !/^[0-9a-f]{64}$/.test(detail.sha256) ||
      typeof detail.geometryValid !== "boolean"
    ) {
      return invalid("Cenário de foto opcional inválido");
    }
    const design = designsByKey.get(detail.designKey);
    if (
      !design ||
      !isPhaseAFamily(design.layoutId) ||
      detail.designVersion !== design.version ||
      detail.family !== design.layoutId ||
      detail.segment !== design.segments[0] ||
      !design.capabilities?.formats.includes(detail.format as DesignFormat)
    ) {
      return invalid("Cenário de foto opcional não pertence ao lote A");
    }
    const dimensions = DESIGN_FORMAT_DIMS[detail.format as DesignFormat];
    const key = `${detail.designKey}|${detail.format}`;
    if (!expectedOptionalPhotoKeys.has(key) || seenOptionalPhotoKeys.has(key)) {
      return invalid("Cenário de foto opcional duplicado ou inesperado");
    }
    seenOptionalPhotoKeys.add(key);
    if (
      !detail.photoApplied ||
      detail.width !== dimensions.w ||
      detail.height !== dimensions.h ||
      detail.bytes > MAX_ART_BYTES ||
      detail.mimeType !== "image/jpeg" ||
      !detail.geometryValid
    ) {
      policyFailed.add(detail.designKey);
    }
  }
  if (seenOptionalPhotoKeys.size !== expectedOptionalPhotoKeys.size) {
    return invalid("Cobertura incompleta dos cenários de foto opcional");
  }

  for (const designKey of policyFailed) {
    if (!hasFailure(designKey)) {
      return invalid("Gate do lote A recalculado não aparece como falha no relatório");
    }
  }

  return {
    trusted: true,
    failed: reportFailed,
    coverage: "full",
  };
}
