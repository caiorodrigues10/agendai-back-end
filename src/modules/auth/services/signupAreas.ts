import type { BusinessSegment } from "@prisma/client";
import type { AppTx } from "@/libs/prismaClient";
import type { ServiceAreaKey } from "@/modules/barbershops/utils/serviceAreas";

const BEAUTY: BusinessSegment[] = ["HAIR_SALON", "NAIL_STUDIO", "LASH_BROW_STUDIO", "BEAUTY_STUDIO"];

/** Grava as modalidades do cadastro; cada uma começa com o horário informado. */
export async function saveSignupAreas(
  tx: AppTx,
  barbershopId: string,
  segment: BusinessSegment,
  areas?: ServiceAreaKey[],
  schedule?: Array<{ dayOfWeek: number; isOpen: boolean; openTime: string; closeTime: string }>
) {
  const chosen = [...new Set(areas ?? [])];
  if (!chosen.length || !BEAUTY.includes(segment)) return;
  await tx.barbershop.update({ where: { id: barbershopId }, data: { serviceAreas: chosen } });
  if (!schedule?.length) return;
  await tx.areaSchedule.createMany({
    data: chosen.flatMap((area) => schedule.map((day) => ({ barbershopId, area, ...day }))),
  });
}
