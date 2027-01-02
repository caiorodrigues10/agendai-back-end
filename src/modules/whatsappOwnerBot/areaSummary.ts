import { prisma } from "@/libs/prismaClient";
import {
  SERVICE_AREA_LABELS,
  SERVICE_AREAS,
  type ServiceAreaKey,
} from "@/modules/barbershops/utils/serviceAreas";

export type AreaByService = Map<string, ServiceAreaKey>;

export async function loadAreaByService(barbershopId: string): Promise<AreaByService> {
  const rows = await prisma.service.findMany({
    where: { barbershopId, area: { not: null } },
    select: { id: true, area: true },
  });
  return new Map(rows.map((row) => [row.id, row.area!]));
}

/**
 * Separa por modalidade. Devolve null quando há menos de duas (salão de uma
 * modalidade só): o resumo continua como antes.
 */
export function groupByArea<T>(
  items: T[],
  areaOf: (item: T) => ServiceAreaKey | null | undefined
): Array<{ label: string; items: T[] }> | null {
  if (new Set(items.map(areaOf).filter(Boolean)).size < 2) return null;
  return [...SERVICE_AREAS, null]
    .map((area) => ({
      label: area ? SERVICE_AREA_LABELS[area] : "Outros",
      items: items.filter((item) => (areaOf(item) ?? null) === area),
    }))
    .filter((group) => group.items.length);
}
