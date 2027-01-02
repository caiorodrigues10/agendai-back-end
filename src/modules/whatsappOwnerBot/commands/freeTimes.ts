import { SERVICE_AREA_LABELS, SERVICE_AREAS, type ServiceAreaKey } from "@/modules/barbershops/utils/serviceAreas";
import type { OwnerBotCommandContext } from "./types";

/**
 * Horários de início livres no dia, usando o serviço mais curto do salão.
 * Já desconta agendamentos, bloqueios, expediente e horários que passaram.
 * `null` = não deu para calcular (sem serviço ou sem profissional).
 */
export async function freeTimes(
  ctx: OwnerBotCommandContext,
  date: string
): Promise<string[] | null> {
  try {
    const services = await ctx.actions.listServices(ctx.actor.barbershopId);
    const shortest = [...services].sort((a, b) => a.avgTimeMinutes - b.avgTimeMinutes)[0];
    if (!shortest) return null;
    const slots = await ctx.actions.availableSlots(ctx.actor.barbershopId, shortest.id, date);
    return slots.map((slot) => slot.time);
  } catch {
    return null;
  }
}

/** Modalidade citada pelo dono ("horários livres de cílios"). */
export function askedArea(text: string): ServiceAreaKey | null {
  const value = text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  if (/\b(cilios?|sobrancelhas?|lash)\b/.test(value)) return "LASH";
  if (/\b(manicure|pedicure|unhas?)\b/.test(value)) return "NAILS";
  if (/\bcabelos?\b/.test(value)) return "HAIR";
  return null;
}

/**
 * Horários livres de cada modalidade, pelo serviço mais curto dela.
 * `null` = salão de uma modalidade só: vale o cálculo geral.
 */
export async function freeTimesByArea(
  ctx: OwnerBotCommandContext,
  date: string,
  only: ServiceAreaKey | null = null
): Promise<Array<{ label: string; times: string[] }> | null> {
  try {
    const services = await ctx.actions.listServices(ctx.actor.barbershopId);
    const usable = services.filter((s) => s.area && s.active !== false);
    const present = SERVICE_AREAS.filter((area) => usable.some((s) => s.area === area));
    if (present.length < 2) return null;
    return await Promise.all(
      present
        .filter((area) => !only || area === only)
        .map(async (area) => {
          const shortest = usable
            .filter((s) => s.area === area)
            .sort((a, b) => a.avgTimeMinutes - b.avgTimeMinutes)[0];
          const slots = await ctx.actions
            .availableSlots(ctx.actor.barbershopId, shortest.id, date)
            .catch(() => []);
          return { label: SERVICE_AREA_LABELS[area], times: slots.map((slot) => slot.time) };
        })
    );
  } catch {
    return null;
  }
}
