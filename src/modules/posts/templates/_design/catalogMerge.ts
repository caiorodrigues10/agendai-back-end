import type { CatalogCandidate } from "./catalogPlan";
import type { DesignSpec } from "./spec";

export type CatalogIdentity = {
  key: string;
  version: number;
};

export type CatalogMergeResult = {
  catalog: DesignSpec[];
  preserved: number;
  appended: number;
  appendedIdentities: CatalogIdentity[];
};

export class CatalogMergeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CatalogMergeError";
  }
}

export function catalogIdentity(entry: CatalogIdentity): string {
  return `${entry.key}@${entry.version}`;
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([left], [right]) => left.localeCompare(right));
  return `{${entries
    .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`)
    .join(",")}}`;
}

function withoutStatus(entry: DesignSpec | CatalogCandidate): Record<string, unknown> {
  const { status: _status, ...rest } = entry as DesignSpec & { status?: unknown };
  return rest;
}

function assertUnique(entries: readonly (DesignSpec | CatalogCandidate)[]): void {
  const identities = new Set<string>();
  for (const entry of entries) {
    const identity = catalogIdentity(entry);
    if (identities.has(identity)) {
      throw new CatalogMergeError(`Identidade de catálogo duplicada: ${identity}`);
    }
    identities.add(identity);
  }
}

/**
 * Mescla um candidato de forma monotônica.
 *
 * - entradas existentes são preservadas na ordem e com o mesmo `status`;
 * - uma entrada existente nunca é rebaixada, removida ou sobrescrita;
 * - uma entrada candidata ausente é anexada como `draft`;
 * - drift dos campos de uma identidade existente reprova a operação, pois
 *   uma mudança imutável exige uma nova `version`.
 */
export function mergeCatalogMonotonic(
  existing: readonly DesignSpec[],
  candidate: readonly CatalogCandidate[],
): CatalogMergeResult {
  assertUnique(existing);
  assertUnique(candidate);

  const candidateByIdentity = new Map(
    candidate.map((entry) => [catalogIdentity(entry), entry]),
  );
  const existingIdentities = new Set(existing.map(catalogIdentity));
  const catalog: DesignSpec[] = [];

  for (const entry of existing) {
    const identity = catalogIdentity(entry);
    const candidateEntry = candidateByIdentity.get(identity);
    if (candidateEntry) {
      const existingPayload = stableJson(withoutStatus(entry));
      const candidatePayload = stableJson(withoutStatus(candidateEntry));
      if (existingPayload !== candidatePayload) {
        throw new CatalogMergeError(
          `Drift imutável em ${identity}; publique uma nova version`,
        );
      }
    }
    catalog.push(entry);
  }

  const appendedIdentities: CatalogIdentity[] = [];
  for (const entry of candidate) {
    const identity = catalogIdentity(entry);
    if (existingIdentities.has(identity)) continue;
    catalog.push({ ...entry, status: "draft" });
    appendedIdentities.push({ key: entry.key, version: entry.version });
  }

  return {
    catalog,
    preserved: existing.length,
    appended: appendedIdentities.length,
    appendedIdentities,
  };
}
