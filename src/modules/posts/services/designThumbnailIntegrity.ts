import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { DESIGN_CATALOG } from "../templates/_design/catalog";
import { designThumbnailUrl, DESIGN_THUMBNAIL_MANIFEST } from "./designThumbnails";

const ASSET_DIR = path.join(
  process.cwd(),
  "src/modules/posts/templates/assets/thumbnails"
);

export type ThumbnailIntegrityReport = {
  /** Designs do catálogo verificados. */
  designs: number;
  /** Miniaturas referenciadas pelo catálogo. */
  referenced: number;
  /** Design sem miniatura resolvível. */
  missingThumbnail: Array<{ designKey: string; version: number }>;
  /** Arquivo referenciado que não existe no disco. */
  missingFiles: Array<{ designKey: string; version: number; file: string }>;
  /** Nome do arquivo ≠ SHA-256 do conteúdo (ou ≠ sha256 do manifesto). */
  hashMismatches: Array<{ designKey: string; version: number; file: string }>;
  /** Entradas do manifesto sem design correspondente no catálogo. */
  manifestOnly: string[];
  /** Designs do catálogo sem entrada no manifesto. */
  catalogOnly: string[];
  /** Arquivos no diretório que o manifesto não lista. */
  orphanFiles: string[];
  /** Divergências que quebram o contrato catálogo ↔ manifesto ↔ disco. */
  ok: boolean;
};

function fileFromUrl(url: string | null): string | null {
  if (!url) return null;
  const match = /\/api\/posts\/design-thumbnails\/([0-9a-f]{64}\.jpg)$/.exec(url);
  return match ? match[1] : null;
}

/**
 * Verifica (sem abrir as imagens) que catálogo, manifesto e arquivos em disco
 * estão em acordo:
 *
 * - todo design do catálogo resolve uma miniatura existente;
 * - o SHA-256 do conteúdo é exatamente o hash do nome do arquivo;
 * - o manifesto lista exatamente os arquivos referenciados pelo catálogo;
 * - não há arquivos órfãos no diretório de miniaturas.
 */
export function verifyDesignThumbnailIntegrity(): ThumbnailIntegrityReport {
  const manifestEntries = DESIGN_THUMBNAIL_MANIFEST.thumbnails;
  const manifestByFile = new Map(manifestEntries.map(entry => [entry.file, entry]));
  const manifestFiles = new Set(manifestByFile.keys());

  const missingThumbnail: ThumbnailIntegrityReport["missingThumbnail"] = [];
  const missingFiles: ThumbnailIntegrityReport["missingFiles"] = [];
  const hashMismatches: ThumbnailIntegrityReport["hashMismatches"] = [];
  const catalogFiles = new Set<string>();
  const catalogKeys = new Set<string>();

  for (const design of DESIGN_CATALOG) {
    catalogKeys.add(`${design.key}@${design.version}`);
    const file = fileFromUrl(designThumbnailUrl(design.key, design.version));
    if (!file) {
      missingThumbnail.push({ designKey: design.key, version: design.version });
      continue;
    }
    catalogFiles.add(file);
    const absolute = path.join(ASSET_DIR, file);
    if (!existsSync(absolute)) {
      missingFiles.push({ designKey: design.key, version: design.version, file });
      continue;
    }
    const digest = createHash("sha256").update(readFileSync(absolute)).digest("hex");
    const entry = manifestByFile.get(file);
    if (digest !== file.slice(0, 64) || !entry || entry.sha256 !== digest) {
      hashMismatches.push({ designKey: design.key, version: design.version, file });
    }
  }

  const manifestOnly = [...manifestFiles]
    .filter(file => !catalogFiles.has(file))
    .sort();
  const catalogOnly = [...catalogFiles]
    .filter(file => !manifestFiles.has(file))
    .sort();
  const manifestDesignKeys = new Set(
    manifestEntries.map(entry => `${entry.designKey}@${entry.version}`)
  );
  const manifestOnlyKeys = [...manifestDesignKeys].filter(key => !catalogKeys.has(key)).sort();
  const catalogOnlyKeys = [...catalogKeys].filter(key => !manifestDesignKeys.has(key)).sort();

  const orphanFiles = existsSync(ASSET_DIR)
    ? readdirSync(ASSET_DIR)
        .filter(name => !manifestFiles.has(name))
        .sort()
    : [];

  const ok =
    missingThumbnail.length === 0 &&
    missingFiles.length === 0 &&
    hashMismatches.length === 0 &&
    manifestOnly.length === 0 &&
    catalogOnly.length === 0 &&
    manifestOnlyKeys.length === 0 &&
    catalogOnlyKeys.length === 0 &&
    orphanFiles.length === 0;

  return {
    designs: DESIGN_CATALOG.length,
    referenced: catalogFiles.size,
    missingThumbnail,
    missingFiles,
    hashMismatches,
    manifestOnly: [...manifestOnly, ...manifestOnlyKeys],
    catalogOnly: [...catalogOnly, ...catalogOnlyKeys],
    orphanFiles,
    ok,
  };
}
