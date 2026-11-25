export const EXPECTED_DESIGN_COUNT = 230;
export const DESIGN_FORMAT_COUNT = 3;
export const EXPECTED_RENDER_COUNT = EXPECTED_DESIGN_COUNT * DESIGN_FORMAT_COUNT;

/** Distância mínima entre duas famílias no mesmo segmento/formato. */
export const MIN_SAME_SEGMENT_FORMAT_HAMMING = 10;

/** Teto de bytes da arte final por render (400 KiB). */
export const MAX_ART_BYTES = 400 * 1024;

export type QaReportSnapshot = {
  scope?: unknown;
  expectedRenders?: unknown;
  renders?: unknown;
  minRequiredDHashHamming?: unknown;
  uniqueSha256?: unknown;
  maxBytes?: unknown;
  failures?: unknown;
  failedDesignKeys?: unknown;
};

export type QaFailureSnapshot = {
  failedDesignKeys?: unknown;
};

export type CatalogQaDecision = {
  trusted: boolean;
  failed: Set<string>;
  reason?: string;
};

/**
 * Avalia o resultado do QA completo sem promover nada por omissão.
 *
 * Só um relatório "ALL" com os 690 renders esperados, o gate dHash de 10 bits,
 * arte ≤ 400 KiB, SHA-256 único por render e listas de falhas coerentes é
 * confiável. Caso contrário, o catálogo inteiro fica em draft (fail-closed).
 */
export function evaluateCatalogQa(
  report: QaReportSnapshot,
  failedFile: QaFailureSnapshot,
): CatalogQaDecision {
  if (
    report.scope !== "ALL" ||
    report.expectedRenders !== EXPECTED_RENDER_COUNT ||
    report.renders !== EXPECTED_RENDER_COUNT ||
    report.minRequiredDHashHamming !== MIN_SAME_SEGMENT_FORMAT_HAMMING ||
    report.uniqueSha256 !== EXPECTED_RENDER_COUNT ||
    typeof report.maxBytes !== "number" ||
    !Number.isFinite(report.maxBytes) ||
    report.maxBytes > MAX_ART_BYTES ||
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
