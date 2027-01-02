const MAIN_AREA: Record<string, string> = {
  HAIR_SALON: "HAIR",
  NAIL_STUDIO: "NAILS",
  LASH_BROW_STUDIO: "LASH",
};

/**
 * Cada modalidade tem sua própria fila. Serviço sem modalidade entra na
 * principal do segmento; sem principal, fica no grupo "OTHER".
 */
export const queueAreaKey = (area?: string | null, segment?: string | null): string =>
  area ?? MAIN_AREA[segment ?? ""] ?? "OTHER";

export function sameQueue<T extends { serviceArea?: string | null }>(
  line: T[],
  area: string | null | undefined,
  segment?: string | null
): T[] {
  const key = queueAreaKey(area, segment);
  return line.filter((item) => queueAreaKey(item.serviceArea, segment) === key);
}

/** Mesmo recorte, como filtro do serviço no banco. */
export function queueAreaWhere(area?: string | null, segment?: string | null) {
  const key = queueAreaKey(area, segment);
  if (key === "OTHER") return { area: null };
  const own = { area: key as "HAIR" | "NAILS" | "LASH" };
  return MAIN_AREA[segment ?? ""] === key ? { OR: [own, { area: null }] } : own;
}
