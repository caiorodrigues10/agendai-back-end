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

export interface QueueStaff { id: string; serviceAreas?: string[] | null }

/**
 * Minutos até cada item começar. Cada modalidade atende um por vez e um mesmo
 * profissional não atende dois ao mesmo tempo. Sem equipe informada, é a soma
 * da própria fila. `next` diz quanto esperaria quem entrasse agora.
 */
export function projectLine<T extends { serviceArea?: string | null; serviceAvgTimeMinutes?: number | null }>(
  line: T[],
  segment?: string | null,
  staff: QueueStaff[] = []
) {
  const areaFree = new Map<string, number>();
  const staffFree = new Map<string, number>();
  const pick = (area: string) => {
    const able = staff.filter(
      (s) => area === "OTHER" || !s.serviceAreas?.length || s.serviceAreas.includes(area)
    );
    const free = (s: QueueStaff) => Math.max(staffFree.get(s.id) ?? 0, areaFree.get(area) ?? 0);
    // Empate: fica com quem atende menos modalidades, e o generalista segue livre.
    const who = able.sort(
      (a, b) => free(a) - free(b) || (a.serviceAreas?.length || 9) - (b.serviceAreas?.length || 9)
    )[0];
    return { who, start: who ? free(who) : areaFree.get(area) ?? 0 };
  };
  const starts = line.map((item) => {
    const area = queueAreaKey(item.serviceArea, segment);
    const { who, start } = pick(area);
    const end = start + (Number(item.serviceAvgTimeMinutes) || 0);
    areaFree.set(area, end);
    if (who) staffFree.set(who.id, end);
    return start;
  });
  return { starts, next: (area?: string | null) => pick(queueAreaKey(area, segment)).start };
}
