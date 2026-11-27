import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { DESIGN_CATALOG } from "../templates/_design/catalog";
import {
  designThumbnailIdentity,
  findDesignThumbnailManifestConflicts,
  type DesignThumbnailManifestDuplicate,
  type DesignThumbnailManifestFileConflict,
} from "./designThumbnailManifest";
import { DESIGN_THUMBNAIL_MANIFEST } from "./designThumbnails";

const ASSET_DIR = path.join(
  process.cwd(),
  "src/modules/posts/templates/assets/thumbnails"
);

export type ThumbnailIntegrityReport = {
  /** Designs do catálogo verificados. */
  designs: number;
  /** Entradas do catálogo resolvidas pelo manifesto. */
  referenced: number;
  /** Total de entradas acumuladas no manifesto. */
  manifestEntries: number;
  /** Design sem miniatura resolvível. */
  missingThumbnail: Array<{ designKey: string; version: number }>;
  /** Arquivo referenciado que não existe no disco. */
  missingFiles: Array<{ designKey: string; version: number; file: string }>;
  /** Nome do arquivo ≠ SHA-256 do conteúdo (ou ≠ sha256 do manifesto). */
  hashMismatches: Array<{ designKey: string; version: number; file: string }>;
  /**
   * Entradas acumuladas que não estão no catálogo atual. São válidas quando
   * referenciam versões históricas e não invalidam a integridade.
   */
  manifestOnly: string[];
  /** Designs do catálogo sem entrada no manifesto. */
  catalogOnly: string[];
  /** Arquivos no diretório que o manifesto não lista. */
  orphanFiles: string[];
  /** Identidades `designKey@version` duplicadas no manifesto. */
  duplicateEntries: DesignThumbnailManifestDuplicate[];
  /** Filename referenciado por mais de uma identidade. */
  conflictingFiles: DesignThumbnailManifestFileConflict[];
  /** Identidades duplicadas no catálogo atual. */
  catalogDuplicates: DesignThumbnailManifestDuplicate[];
  /** Divergências que quebram o contrato catálogo ↔ manifesto ↔ disco. */
  ok: boolean;
};

/**
 * Verifica (sem abrir as imagens) que catálogo, manifesto e arquivos em disco
 * estão em acordo:
 *
 * - todo design do catálogo resolve uma miniatura existente;
 * - todas as entradas acumuladas do manifesto continuam íntegras;
 * - o SHA-256 do conteúdo é exatamente o hash do nome do arquivo;
 * - não há arquivos órfãos no diretório de miniaturas;
 * - identidades e filenames são únicos.
 *
 * Entradas do manifesto que não estão no catálogo atual são tratadas como
 * histórico acumulado válido; elas ainda precisam existir e ter o hash correto.
 */
export function verifyDesignThumbnailIntegrity(): ThumbnailIntegrityReport {
  const manifestEntries = DESIGN_THUMBNAIL_MANIFEST.thumbnails;
  const manifestByIdentity = new Map(
    manifestEntries.map((entry) => [designThumbnailIdentity(entry), entry])
  );
  const manifestFiles = new Set(manifestEntries.map((entry) => entry.file));

  const missingThumbnail: ThumbnailIntegrityReport["missingThumbnail"] = [];
  const missingFiles: ThumbnailIntegrityReport["missingFiles"] = [];
  const hashMismatches: ThumbnailIntegrityReport["hashMismatches"] = [];
  const catalogOnlyKeys: string[] = [];
  const catalogIdentities = new Set<string>();
  const catalogIdentityIndexes = new Map<string, number[]>();
  let referenced = 0;

  DESIGN_CATALOG.forEach((design, index) => {
    const identity = designThumbnailIdentity({
      designKey: design.key,
      version: design.version,
    });
    const indexes = catalogIdentityIndexes.get(identity) ?? [];
    indexes.push(index);
    catalogIdentityIndexes.set(identity, indexes);
    catalogIdentities.add(identity);

    const entry = manifestByIdentity.get(identity);
    if (!entry) {
      missingThumbnail.push({ designKey: design.key, version: design.version });
      catalogOnlyKeys.push(identity);
      return;
    }
    referenced += 1;
  });

  const catalogDuplicates = [...catalogIdentityIndexes.entries()]
    .filter(([, indexes]) => indexes.length > 1)
    .map(([identity, indexes]) => {
      const first = DESIGN_CATALOG[indexes[0]!]!;
      return {
        designKey: first.key,
        version: first.version,
        files: indexes.map(
          (index) => manifestByIdentity.get(identity)?.file ?? "desconhecido"
        ),
      };
    })
    .sort((a, b) =>
      a.designKey === b.designKey
        ? a.version - b.version
        : a.designKey.localeCompare(b.designKey)
    );

  for (const entry of manifestEntries) {
    const absolute = path.join(ASSET_DIR, entry.file);
    if (!existsSync(absolute)) {
      missingFiles.push({
        designKey: entry.designKey,
        version: entry.version,
        file: entry.file,
      });
      continue;
    }

    const buffer = readFileSync(absolute);
    const digest = createHash("sha256").update(buffer).digest("hex");
    if (
      digest !== entry.sha256 ||
      entry.file !== `${entry.sha256}.jpg` ||
      buffer.length !== entry.bytes
    ) {
      hashMismatches.push({
        designKey: entry.designKey,
        version: entry.version,
        file: entry.file,
      });
    }
  }

  const manifestOnly = [...manifestByIdentity.keys()]
    .filter((identity) => !catalogIdentities.has(identity))
    .sort();
  const catalogOnly = [...new Set(catalogOnlyKeys)].sort();

  const conflicts = findDesignThumbnailManifestConflicts(manifestEntries);
  const orphanFiles = existsSync(ASSET_DIR)
    ? readdirSync(ASSET_DIR)
        .filter((name) => !manifestFiles.has(name))
        .sort()
    : [];

  const ok =
    missingThumbnail.length === 0 &&
    missingFiles.length === 0 &&
    hashMismatches.length === 0 &&
    catalogOnly.length === 0 &&
    orphanFiles.length === 0 &&
    conflicts.duplicates.length === 0 &&
    conflicts.conflictingFiles.length === 0 &&
    catalogDuplicates.length === 0;

  return {
    designs: DESIGN_CATALOG.length,
    referenced,
    manifestEntries: manifestEntries.length,
    missingThumbnail,
    missingFiles,
    hashMismatches,
    manifestOnly,
    catalogOnly,
    orphanFiles,
    duplicateEntries: conflicts.duplicates,
    conflictingFiles: conflicts.conflictingFiles,
    catalogDuplicates,
    ok,
  };
}
