/**
 * Catálogo de designs (Fase 2) — 10 famílias × 23 segmentos = 230 entradas.
 *
 * O JSON é gerado por `scripts/posts/build-catalog.ts` e validado no load.
 * Entradas são imutáveis: mudar uma entrada exige nova `version`.
 */
import generatedCatalog from "./catalog.generated.json";
import { isDesignAllowedForSegment } from "./policy";
import { designSpecSchema, type DesignSegment, type DesignSpec } from "./spec";

/** Catálogo validado — falha cedo se o JSON sair do contrato. */
export const DESIGN_CATALOG: DesignSpec[] = (generatedCatalog as unknown[]).map((entry) =>
  designSpecSchema.parse(entry)
);

/**
 * Designs disponíveis para um segmento. O filtro é o mesmo usado pelo
 * controller em create/update/preview: segmento do banco + gate de config.
 */
export function listDesignsForSegment(
  segment: DesignSegment,
  opts: { advertisingRestricted?: boolean } = {}
): DesignSpec[] {
  // O catálogo público oferece uma versão por chave: sempre a mais recente.
  // Versões antigas continuam endereçáveis por `findDesign(key, version)` para
  // posts que preservam a versão usada no momento da criação (R2).
  const latestByKey = new Map<string, DesignSpec>();
  for (const design of DESIGN_CATALOG) {
    const current = latestByKey.get(design.key);
    if (!current || design.version > current.version) latestByKey.set(design.key, design);
  }
  return [...latestByKey.values()].filter((design) =>
    isDesignAllowedForSegment(design, segment, {
      advertisingRestricted: opts.advertisingRestricted,
    })
  );
}

/** Lookup por chave e versão (post salvo preserva a versão original). */
export function findDesign(key: string, version?: number): DesignSpec | undefined {
  const candidates = DESIGN_CATALOG.filter((design) => design.key === key);
  if (!candidates.length) return undefined;
  if (version !== undefined) return candidates.find((design) => design.version === version);
  return candidates.reduce((latest, design) =>
    design.version > latest.version ? design : latest
  );
}

/** Contagens ativas/draft por segmento para relatórios operational. */
export function catalogCountsBySegment(): Record<
  DesignSegment,
  { active: number; draft: number }
> {
  const counts = {} as Record<DesignSegment, { active: number; draft: number }>;
  const latestByKey = new Map<string, DesignSpec>();
  for (const design of DESIGN_CATALOG) {
    const current = latestByKey.get(design.key);
    if (!current || design.version > current.version) latestByKey.set(design.key, design);
  }
  for (const design of latestByKey.values()) {
    for (const segment of design.segments) {
      counts[segment] ??= { active: 0, draft: 0 };
      counts[segment][design.status] += 1;
    }
  }
  return counts;
}
