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
