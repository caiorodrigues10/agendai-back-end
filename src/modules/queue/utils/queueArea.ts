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

export interface QueueStaff { id: string; serviceAreas?: string[] | null; role?: string }

const BEAUTY = new Set(["HAIR_SALON", "NAIL_STUDIO", "LASH_BROW_STUDIO", "BEAUTY_STUDIO"]);

/**
 * Minutos até cada item começar. No salão de beleza, cada profissional atende um
 * por vez, e duas na mesma modalidade atendem em paralelo. A dona sem modalidade
 * marcada não conta quando há outras profissionais. Nos outros segmentos, cada
 * fila atende um por vez. Sem equipe informada, é a soma da própria fila. `next` diz quanto esperaria quem entrasse agora.
 */
export function projectLine<T extends { serviceArea?: string | null; serviceAvgTimeMinutes?: number | null }>(
  line: T[],
  segment?: string | null,
  staff: QueueStaff[] = []
) {
  const areaFree = new Map<string, number>();
  const staffFree = new Map<string, number>();
  const parallel = BEAUTY.has(segment ?? "");
  const working = parallel ? staff.filter((s) => s.role !== "OWNER" || s.serviceAreas?.length) : staff;
  const pick = (area: string) => {
    const does = (s: QueueStaff) =>
      area === "OTHER" || !s.serviceAreas?.length || s.serviceAreas.includes(area);
    const first = working.filter(does);
    const able = first.length ? first : staff.filter(does);
    const free = (s: QueueStaff) =>
      Math.max(staffFree.get(s.id) ?? 0, parallel ? 0 : areaFree.get(area) ?? 0);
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
