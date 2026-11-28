/**
 * Catálogo de designs — 230 designs legados ativos + lote A em revisão.
 *
 * O JSON é gerado por `scripts/posts/build-catalog.ts` e validado no load.
 * Entradas são imutáveis: mudar uma entrada exige nova `version`.
 */
import generatedCatalog from "./catalog.generated.json";
import { isDesignAllowedForSegment, type DesignPolicy } from "./policy";
import { designSpecSchema, type DesignSegment, type DesignSpec } from "./spec";

/** Catálogo validado — falha cedo se o JSON sair do contrato. */
export const DESIGN_CATALOG: DesignSpec[] = (generatedCatalog as unknown[]).map((entry) =>
  designSpecSchema.parse(entry),
);

const catalogIdentities = new Set<string>();
for (const design of DESIGN_CATALOG) {
  const identity = `${design.key}@${design.version}`;
  if (catalogIdentities.has(identity)) {
    throw new Error(`Identidade de catálogo duplicada: ${identity}`);
  }
  catalogIdentities.add(identity);
}

function latestByKeyAndStatus(
  catalog: readonly DesignSpec[],
  status: DesignSpec["status"],
): Map<string, DesignSpec> {
  const latest = new Map<string, DesignSpec>();
  for (const design of catalog) {
    if (design.status !== status) continue;
    const current = latest.get(design.key);
    if (!current || design.version > current.version) latest.set(design.key, design);
  }
  return latest;
}

/**
 * Designs públicos de um segmento: uma versão ativa mais recente por chave.
 * Uma versão draft mais recente nunca oculta a versão ativa anterior.
 */
export function listDesignsForSegmentFromCatalog(
  catalog: readonly DesignSpec[],
  segment: DesignSegment,
  opts: DesignPolicy = {},
): DesignSpec[] {
  const latestActive = latestByKeyAndStatus(catalog, "active");
  return [...latestActive.values()].filter((design) =>
    isDesignAllowedForSegment(design, segment, opts),
  );
}

/**
 * Designs disponíveis para um segmento. O filtro é o mesmo usado pelo
 * controller em create/update/preview: segmento do banco + gate de config.
 */
export function listDesignsForSegment(
  segment: DesignSegment,
  opts: DesignPolicy = {},
): DesignSpec[] {
  return listDesignsForSegmentFromCatalog(DESIGN_CATALOG, segment, opts);
}

/**
 * Design padrão público de um segmento.
 *
 * A ordem do catálogo é estável e a primeira entrada elegível é a família
 * `ouro-escuro@1` de cada segmento. Ela serve à normalização de posts antigos
 * e ao auto-post: assim um post legado ganha uma chave real do Design v3 sem
 * backfill e sem expor uma família `draft`.
 */
export function defaultDesignForSegment(
  segment: DesignSegment,
  opts: DesignPolicy = {},
): DesignSpec | undefined {
  return listDesignsForSegment(segment, opts)[0];
}

/**
 * Lookup da identidade persistida, independentemente do status.
 *
 * Serve para distinguir uma chave que realmente saiu do catálogo de uma
 * família que existe, mas está `draft` ou fora do segmento. A primeira pode
 * receber fallback ao editar um post antigo; a segunda deve continuar
 * sujeita à validação estrita da política.
 */
export function findDesignIdentity(key: string, version?: number): DesignSpec | undefined {
  const candidates = DESIGN_CATALOG.filter((design) => design.key === key);
  if (!candidates.length) return undefined;
  if (version !== undefined) return candidates.find((design) => design.version === version);
  return candidates.reduce<DesignSpec | undefined>(
    (latest, design) =>
      !latest || design.version > latest.version ? design : latest,
    undefined,
  );
}

/** Lookup por chave e versão (post salvo preserva a versão original). */
export function findDesign(key: string, version?: number): DesignSpec | undefined {
  const candidates = DESIGN_CATALOG.filter((design) => design.key === key);
  if (!candidates.length) return undefined;
  if (version !== undefined) return candidates.find((design) => design.version === version);
  return candidates
    .filter((design) => design.status === "active")
    .reduce<DesignSpec | undefined>(
      (latest, design) =>
        !latest || design.version > latest.version ? design : latest,
      undefined,
    );
}

/** Contagens ativas/draft por segmento para relatórios operacional. */
export function catalogCountsBySegment(): Record<
  DesignSegment,
  { active: number; draft: number }
> {
  const counts = {} as Record<DesignSegment, { active: number; draft: number }>;
  const latestByStatus = [
    latestByKeyAndStatus(DESIGN_CATALOG, "active"),
    latestByKeyAndStatus(DESIGN_CATALOG, "draft"),
  ];
  for (const latest of latestByStatus) {
    for (const design of latest.values()) {
      for (const segment of design.segments) {
        counts[segment] ??= { active: 0, draft: 0 };
        counts[segment][design.status] += 1;
      }
    }
  }
  return counts;
}
