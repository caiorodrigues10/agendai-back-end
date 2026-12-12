import { MAX_IMPORT_CELL_LENGTH } from "../dataImport.constants";

/**
 * Normaliza os cabeçalhos: remove quebras de linha, corta o tamanho máximo e
 * garante nomes únicos (sufixo numérico) para não perder colunas.
 */
export function normalizeHeaders(rawHeaders: string[]): string[] {
  const seen = new Map<string, number>();
  return rawHeaders.map((raw, index) => {
    const base = String(raw ?? "")
      .replace(/[\u0000-\u001f\u007f]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, MAX_IMPORT_CELL_LENGTH) || `Coluna ${index + 1}`;
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count === 0 ? base : `${base} (${count + 1})`;
  });
}
