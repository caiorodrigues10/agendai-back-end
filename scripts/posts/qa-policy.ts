import {
  STOCK_MOSAIC_LUMINANCE_THRESHOLD,
  STOCK_MOSAIC_MAX_NEIGHBOR_RATIO,
} from "./stock-assets";

export const EXPECTED_DESIGN_COUNT = 230;
export const DESIGN_FORMAT_COUNT = 3;
export const EXPECTED_RENDER_COUNT = EXPECTED_DESIGN_COUNT * DESIGN_FORMAT_COUNT;

/** Versão do relatório/QA; impede promover um relatório anterior ao Design v3. */
export const QA_REPORT_VERSION = 3;

/** Distância mínima entre duas famílias no mesmo segmento/formato. */
export const MIN_SAME_SEGMENT_FORMAT_HAMMING = 10;

/** Teto de bytes da arte final por render (400 KiB). */
export const MAX_ART_BYTES = 400 * 1024;

/**
 * Teto da altura sem elemento de conteúdo no perfil realista.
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

/** Máximos observados nas duas famílias de referência do perfil realista. */
export const REFERENCE_EMPTY_AREA_MAX_BY_FORMAT = {
  square: 0.409,
  portrait: 0.489,
  story: 0.59,
} as const;

/** Perfil de composição usado na medição de área vertical. */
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
  uniqueSha256?: unknown;
  realisticUniqueSha256?: unknown;
  maxBytes?: unknown;
  realisticMaxBytes?: unknown;
  failures?: unknown;
  failedDesignKeys?: unknown;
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
    profile?: unknown;
    restrictedProfile?: unknown;
    evaluation?: unknown;
    maxObservedByFormat?: Record<string, unknown>;
    limitsByFormat?: Record<string, unknown>;
    referenceMaxByFormat?: Record<string, unknown>;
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

/**
 * Avalia o resultado do QA completo sem promover nada por omissão.
 *
 * Só um relatório "ALL" da versão atual, com 690 renders completos e 690
 * realistas, o gate dHash de 10 bits, arte ≤ 400 KiB, SHA-256 único por
 * render, preflight de mosaico e área vazia dentro dos limites é confiável.
 * Caso contrário, o catálogo inteiro fica em draft (fail-closed).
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
    report.uniqueSha256 !== EXPECTED_RENDER_COUNT ||
    report.realisticUniqueSha256 !== EXPECTED_RENDER_COUNT ||
    report.gates?.expectedRenders !== EXPECTED_RENDER_COUNT ||
    report.gates?.minStockAssets !== 69 ||
    report.checks?.realisticProfile !== EXPECTED_RENDER_COUNT ||
    report.checks?.emptyArea !== EXPECTED_RENDER_COUNT ||
    !finiteNumber(report.maxBytes) ||
    report.maxBytes > MAX_ART_BYTES ||
    !finiteNumber(report.realisticMaxBytes) ||
    report.realisticMaxBytes > MAX_ART_BYTES ||
    !Array.isArray(report.failures) ||
    !Array.isArray(report.failedDesignKeys) ||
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
    emptyArea.profile !== EMPTY_AREA_PROFILE ||
    emptyArea.restrictedProfile !== RESTRICTED_EMPTY_AREA_PROFILE ||
    emptyArea.evaluation !== "rendered-and-resolved"
  ) {
    return {
      trusted: false,
      failed: new Set(),
      reason: "Perfil realista de área vazia ausente ou incompatível",
    };
  }
  for (const format of Object.keys(MAX_EMPTY_AREA_RATIO_BY_FORMAT) as DesignFormatKey[]) {
    const observed = emptyArea.maxObservedByFormat?.[format];
    const limit = emptyArea.limitsByFormat?.[format];
    const reference = emptyArea.referenceMaxByFormat?.[format];
    if (
      !finiteNumber(observed) ||
      observed < 0 ||
      !finiteNumber(limit) ||
      !finiteNumber(reference) ||
      limit !== MAX_EMPTY_AREA_RATIO_BY_FORMAT[format] ||
      reference !== REFERENCE_EMPTY_AREA_MAX_BY_FORMAT[format] ||
      observed > MAX_EMPTY_AREA_RATIO_BY_FORMAT[format]
    ) {
      return {
        trusted: false,
        failed: new Set(),
        reason: `Área vazia fora do gate vigente no formato ${format}`,
      };
    }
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
