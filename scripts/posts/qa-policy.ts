import { DESIGN_SEGMENTS } from "../../src/modules/posts/templates/_design/spec";
import { isAdvertisingRestricted } from "../../src/shared/segments/advertising";
import {
  STOCK_MOSAIC_LUMINANCE_THRESHOLD,
  STOCK_MOSAIC_MAX_NEIGHBOR_RATIO,
} from "./stock-assets";

export const EXPECTED_DESIGN_COUNT = 230;
export const DESIGN_FORMAT_COUNT = 3;
export const EXPECTED_RENDER_COUNT = EXPECTED_DESIGN_COUNT * DESIGN_FORMAT_COUNT;

/** Versão do relatório/QA; impede promover um relatório anterior ao Design v4. */
export const QA_REPORT_VERSION = 4;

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

export type QaReportSnapshot = {
  qaVersion?: unknown;
  scope?: unknown;
  expectedRenders?: unknown;
  renders?: unknown;
  expectedRealisticRenders?: unknown;
  realisticRenders?: unknown;
  minRequiredDHashHamming?: unknown;
  minDHashHammingWithinSegmentAndFormat?: unknown;
  realisticMinDHashHammingWithinSegmentAndFormat?: unknown;
  uniqueSha256?: unknown;
  realisticUniqueSha256?: unknown;
  maxBytes?: unknown;
  realisticMaxBytes?: unknown;
  failures?: unknown;
  failedDesignKeys?: unknown;
  warnings?: unknown;
  gates?: {
    expectedRenders?: unknown;
    minStockAssets?: unknown;
  };
  checks?: {
    realisticProfile?: unknown;
    emptyArea?: unknown;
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
};

export type QaFailureSnapshot = {
  failedDesignKeys?: unknown;
};

export type CatalogQaDecision = {
  trusted: boolean;
  failed: Set<string>;
  reason?: string;
};

function finiteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isValidEmptyAreaWarning(value: unknown): boolean {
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

/**
 * Avalia o resultado do QA completo sem promover nada por omissão.
 *
 * Só um relatório "ALL" da versão atual, com 690 renders completos e 690
 * realistas, o gate dHash de 10 bits no perfil completo, arte ≤ 400 KiB,
 * SHA-256 único por render, preflight de mosaico e área vazia dentro dos
 * limites nos dois perfis é confiável. A distância dHash realista é apenas
 * observada no relatório, sem ampliar o gate. Caso contrário, o catálogo
 * inteiro fica em draft (fail-closed).
 */
export function evaluateCatalogQa(
  report: QaReportSnapshot,
  failedFile: QaFailureSnapshot,
): CatalogQaDecision {
  if (
    report.qaVersion !== QA_REPORT_VERSION ||
    report.scope !== "ALL" ||
    report.expectedRenders !== EXPECTED_RENDER_COUNT ||
    report.renders !== EXPECTED_RENDER_COUNT ||
    report.expectedRealisticRenders !== EXPECTED_RENDER_COUNT ||
    report.realisticRenders !== EXPECTED_RENDER_COUNT ||
    report.minRequiredDHashHamming !== MIN_SAME_SEGMENT_FORMAT_HAMMING ||
    !finiteNumber(report.minDHashHammingWithinSegmentAndFormat) ||
    report.minDHashHammingWithinSegmentAndFormat < MIN_SAME_SEGMENT_FORMAT_HAMMING ||
    !finiteNumber(report.realisticMinDHashHammingWithinSegmentAndFormat) ||
    report.realisticMinDHashHammingWithinSegmentAndFormat < 0 ||
    report.realisticMinDHashHammingWithinSegmentAndFormat > 64 ||
    report.uniqueSha256 !== EXPECTED_RENDER_COUNT ||
    report.realisticUniqueSha256 !== EXPECTED_RENDER_COUNT ||
    report.gates?.expectedRenders !== EXPECTED_RENDER_COUNT ||
    report.gates?.minStockAssets !== 69 ||
    report.checks?.realisticProfile !== EXPECTED_RENDER_COUNT ||
    report.checks?.emptyArea !== EXPECTED_RENDER_COUNT * 2 ||
    !finiteNumber(report.maxBytes) ||
    report.maxBytes > MAX_ART_BYTES ||
    !finiteNumber(report.realisticMaxBytes) ||
    report.realisticMaxBytes > MAX_ART_BYTES ||
    !Array.isArray(report.failures) ||
    !Array.isArray(report.failedDesignKeys) ||
    !Array.isArray(report.warnings) ||
    !Array.isArray(failedFile.failedDesignKeys)
  ) {
    return {
      trusted: false,
      failed: new Set(),
      reason:
        "Relatório de QA inválido, incompleto, com arte acima do teto ou gerado com outro gate",
    };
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
    return {
      trusted: false,
      failed: new Set(),
      reason: "Preflight de mosaico ausente ou fora da calibração vigente",
    };
  }

  const emptyArea = report.emptyArea;
  if (
    !emptyArea ||
    !Array.isArray(emptyArea.profiles) ||
    emptyArea.profiles.length !== EMPTY_AREA_PROFILE_IDS.length ||
    !EMPTY_AREA_PROFILE_IDS.every((profile) => emptyArea.profiles?.includes(profile)) ||
    emptyArea.evaluation !== "rendered-and-resolved" ||
    emptyArea.warningThresholdPercentagePoints !==
      EMPTY_AREA_WARNING_SLACK_PERCENTAGE_POINTS
  ) {
    return {
      trusted: false,
      failed: new Set(),
      reason: "Gate de área vazia dos dois perfis ausente ou incompatível",
    };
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
      return {
        trusted: false,
        failed: new Set(),
        reason: `Máxima de área vazia ausente no perfil ${profile}`,
      };
    }
    const maxima = profileMaxima as Record<string, unknown>;
    const references = profileReferences as Record<string, unknown>;
    for (const format of Object.keys(MAX_EMPTY_AREA_RATIO_BY_FORMAT) as DesignFormatKey[]) {
      const observed = maxima[format];
      const limit = emptyArea.limitsByFormat?.[format];
      const reference = references[format];
      if (
        !finiteNumber(observed) ||
        observed < 0 ||
        !finiteNumber(limit) ||
        !finiteNumber(reference) ||
        reference < 0 ||
        limit !== MAX_EMPTY_AREA_RATIO_BY_FORMAT[format] ||
        observed > MAX_EMPTY_AREA_RATIO_BY_FORMAT[format] ||
        reference > observed + 0.000_001 ||
        reference !== REFERENCE_EMPTY_AREA_MAX_BY_PROFILE[profile][format]
      ) {
        return {
          trusted: false,
          failed: new Set(),
          reason: `Área vazia fora do gate vigente em ${profile}/${format}`,
        };
      }
    }
  }

  const warningKeys = new Set<string>();
  for (const warning of report.warnings as unknown[]) {
    if (!isValidEmptyAreaWarning(warning)) {
      return {
        trusted: false,
        failed: new Set(),
        reason: "Relatório de QA contém alerta de área vazia inválido",
      };
    }
    const warningKey = [
      (warning as { designKey: string }).designKey,
      (warning as { profile: string }).profile,
      (warning as { format: string }).format,
    ].join("|");
    if (warningKeys.has(warningKey)) {
      return {
        trusted: false,
        failed: new Set(),
        reason: "Relatório de QA contém alerta de área vazia duplicado",
      };
    }
    warningKeys.add(warningKey);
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
    return {
      trusted: false,
      failed: new Set(),
      reason: "Relatório de QA e arquivo de falhas não correspondem",
    };
  }

  const failureKeys = new Set<string>();
  for (const failure of report.failures) {
    if (!failure || typeof failure !== "object") {
      return {
        trusted: false,
        failed: new Set(),
        reason: "Relatório de QA contém falha sem chave de design",
      };
    }
    const key = (failure as { designKey?: unknown }).designKey;
    if (typeof key !== "string" || !key) {
      return {
        trusted: false,
        failed: new Set(),
        reason: "Relatório de QA contém falha sem chave de design",
      };
    }
    failureKeys.add(key);
  }
  if (
    failureKeys.size !== reportFailed.size ||
    [...reportFailed].some((key) => !failureKeys.has(key))
  ) {
    return {
      trusted: false,
      failed: new Set(),
      reason: "Lista de designs reprovados não corresponde às falhas do relatório",
    };
  }

  return { trusted: true, failed: reportFailed };
}
