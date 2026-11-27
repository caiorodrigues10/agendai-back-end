const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const THUMBNAIL_FILE_PATTERN = /^[0-9a-f]{64}\.jpg$/;

export type DesignThumbnailEntry = {
  designKey: string;
  version: number;
  segment: string;
  file: string;
  sha256: string;
  bytes: number;
  width: number;
  height: number;
};

export type DesignThumbnailManifest = {
  generatedAt: string;
  thumbnails: DesignThumbnailEntry[];
};

export type DesignThumbnailManifestDuplicate = {
  designKey: string;
  version: number;
  files: string[];
};

export type DesignThumbnailManifestFileConflict = {
  file: string;
  identities: string[];
};

export type DesignThumbnailManifestConflicts = {
  duplicates: DesignThumbnailManifestDuplicate[];
  conflictingFiles: DesignThumbnailManifestFileConflict[];
};

/** Erro de contrato do manifesto, com todos os problemas encontrados. */
export class DesignThumbnailManifestError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(`Manifesto de miniaturas inválido:\n- ${issues.join("\n- ")}`);
    this.name = "DesignThumbnailManifestError";
    this.issues = [...issues];
  }
}

export function designThumbnailIdentity(
  entry: Pick<DesignThumbnailEntry, "designKey" | "version">
): string {
  return `${entry.designKey}@${entry.version}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Encontra ambiguidades de identidade e de nome de arquivo.
 *
 * Uma identidade é `designKey@version`. Um filename só pode pertencer a uma
 * identidade; assim o carregamento por URL nunca depende da ordem do array.
 */
export function findDesignThumbnailManifestConflicts(
  entries: readonly DesignThumbnailEntry[]
): DesignThumbnailManifestConflicts {
  const entriesByIdentity = new Map<string, number[]>();
  const identitiesByFile = new Map<string, Map<string, number[]>>();

  entries.forEach((entry, index) => {
    const identity = designThumbnailIdentity(entry);
    const identityIndexes = entriesByIdentity.get(identity) ?? [];
    identityIndexes.push(index);
    entriesByIdentity.set(identity, identityIndexes);

    const owners = identitiesByFile.get(entry.file) ?? new Map<string, number[]>();
    const ownerIndexes = owners.get(identity) ?? [];
    ownerIndexes.push(index);
    owners.set(identity, ownerIndexes);
    identitiesByFile.set(entry.file, owners);
  });

  const duplicates = [...entriesByIdentity.entries()]
    .filter(([, indexes]) => indexes.length > 1)
    .map(([, indexes]) => {
      const first = entries[indexes[0]!]!;
      return {
        designKey: first.designKey,
        version: first.version,
        files: [...new Set(indexes.map((index) => entries[index]!.file))],
      };
    })
    .sort((a, b) =>
      a.designKey === b.designKey
        ? a.version - b.version
        : a.designKey.localeCompare(b.designKey)
    );

  const conflictingFiles = [...identitiesByFile.entries()]
    .filter(([, owners]) => owners.size > 1)
    .map(([file, owners]) => ({
      file,
      identities: [...owners.keys()].sort(),
    }))
    .sort((a, b) => a.file.localeCompare(b.file));

  return { duplicates, conflictingFiles };
}

function validateEntry(
  value: unknown,
  index: number,
  issues: string[]
): void {
  const label = `thumbnails[${index}]`;
  if (!isRecord(value)) {
    issues.push(`${label} deve ser um objeto`);
    return;
  }

  if (typeof value.designKey !== "string" || value.designKey.length === 0) {
    issues.push(`${label}.designKey deve ser uma string não vazia`);
  }
  if (!Number.isInteger(value.version) || (value.version as number) < 1) {
    issues.push(`${label}.version deve ser um inteiro positivo`);
  }
  if (typeof value.segment !== "string" || value.segment.length === 0) {
    issues.push(`${label}.segment deve ser uma string não vazia`);
  }
  if (
    typeof value.file !== "string" ||
    !THUMBNAIL_FILE_PATTERN.test(value.file)
  ) {
    issues.push(`${label}.file deve seguir o formato sha256.jpg`);
  }
  if (
    typeof value.sha256 !== "string" ||
    !SHA256_PATTERN.test(value.sha256)
  ) {
    issues.push(`${label}.sha256 deve ser um SHA-256 hexadecimal`);
  }
  if (
    typeof value.file === "string" &&
    typeof value.sha256 === "string" &&
    value.file !== `${value.sha256}.jpg`
  ) {
    issues.push(`${label}.file deve ser derivado de sha256`);
  }
  if (!Number.isInteger(value.bytes) || (value.bytes as number) <= 0) {
    issues.push(`${label}.bytes deve ser um inteiro positivo`);
  }
  if (!Number.isInteger(value.width) || (value.width as number) <= 0) {
    issues.push(`${label}.width deve ser um inteiro positivo`);
  }
  if (!Number.isInteger(value.height) || (value.height as number) <= 0) {
    issues.push(`${label}.height deve ser um inteiro positivo`);
  }
}

/**
 * Valida o contrato do manifesto sem alterar seus valores.
 *
 * A validação é estrita o suficiente para falhar antes de qualquer render ou
 * escrita e também protege o carregamento em runtime.
 */
export function parseDesignThumbnailManifest(
  value: unknown
): DesignThumbnailManifest {
  const issues: string[] = [];

  if (!isRecord(value)) {
    throw new DesignThumbnailManifestError(["manifesto deve ser um objeto"]);
  }
  if (
    typeof value.generatedAt !== "string" ||
    value.generatedAt.length === 0
  ) {
    issues.push("generatedAt deve ser uma string não vazia");
  }
  if (!Array.isArray(value.thumbnails)) {
    issues.push("thumbnails deve ser um array");
    throw new DesignThumbnailManifestError(issues);
  }

  value.thumbnails.forEach((entry, index) =>
    validateEntry(entry, index, issues)
  );

  if (issues.length === 0) {
    const entries = value.thumbnails as unknown as DesignThumbnailEntry[];
    const conflicts = findDesignThumbnailManifestConflicts(entries);
    for (const duplicate of conflicts.duplicates) {
      issues.push(
        `identidade duplicada ${designThumbnailIdentity(duplicate)} (${duplicate.files.join(", ")})`
      );
    }
    for (const conflict of conflicts.conflictingFiles) {
      issues.push(
        `filename ${conflict.file} pertence a ${conflict.identities.join(", ")}`
      );
    }
  }

  if (issues.length > 0) {
    throw new DesignThumbnailManifestError(issues);
  }

  // Preserva o objeto original (e possíveis metadados futuros) após validar.
  return value as unknown as DesignThumbnailManifest;
}

/**
 * Mescla entradas novas sem alterar as existentes.
 *
 * `generatedAt`, a ordem e os valores das entradas antigas são preservados.
 * Qualquer identidade ou filename ambíguo interrompe a mesclagem.
 */
export function mergeDesignThumbnailManifest(
  existing: DesignThumbnailManifest,
  additions: readonly DesignThumbnailEntry[]
): DesignThumbnailManifest {
  const parsedExisting = parseDesignThumbnailManifest(existing);
  parseDesignThumbnailManifest({
    generatedAt: parsedExisting.generatedAt,
    thumbnails: additions,
  });

  if (additions.length === 0) return parsedExisting;

  const merged = {
    ...parsedExisting,
    thumbnails: [...parsedExisting.thumbnails, ...additions],
  };
  return parseDesignThumbnailManifest(merged);
}

export function serializeDesignThumbnailManifest(
  manifest: DesignThumbnailManifest
): string {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}
