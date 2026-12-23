/**
 * Mensagem lida com atraso não é executada: o dono é perguntado antes.
 * Vale até o fim do expediente do dia em que ela chegou.
 */
import { prisma } from "@/libs/prismaClient";
import { requestContext } from "@/shared/infra/http/requestContext";
import { shopDateTimeInstant } from "@/modules/financial/ledger/shopTime";

export const LATE_AFTER_MS = 5 * 60_000;

export type DaySchedule = { isOpen: boolean; openTime: string; closeTime: string } | null;

function calendarDate(instant: number, timezone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(new Date(instant));
}

/** Fechamento do dia; sem expediente, ou mensagem já depois dele, vale até 23:59. */
export function validUntil(receivedAt: number, timezone: string, schedule: DaySchedule): number {
  const date = calendarDate(receivedAt, timezone);
  const endOfDay = shopDateTimeInstant(date, "23:59", timezone)!.getTime() + 59_999;
  if (!schedule?.isOpen) return endOfDay;
  const close = shopDateTimeInstant(date, schedule.closeTime, timezone)?.getTime();
  if (close === undefined) return endOfDay;
  // Fecha depois da meia-noite.
  if (schedule.closeTime <= schedule.openTime) return close + 86_400_000;
  return receivedAt < close ? close : endOfDay;
}

export async function loadValidUntil(
  barbershopId: string,
  timezone: string,
  receivedAt: number
): Promise<number> {
  const dayOfWeek = new Date(`${calendarDate(receivedAt, timezone)}T12:00:00Z`).getUTCDay();
  let schedule: DaySchedule = null;
  try {
    schedule = await requestContext.run({ barbershopId }, async () =>
      prisma.schedule.findUnique({
        where: { barbershopId_dayOfWeek: { barbershopId, dayOfWeek } },
        select: { isOpen: true, openTime: true, closeTime: true },
      })
    );
  } catch {
    // Sem o horário, vale o fim do dia.
  }
  return validUntil(receivedAt, timezone, schedule);
}

export function lateQuestion(text: string, receivedAt: number, timezone: string): string {
  const time = new Intl.DateTimeFormat("pt-BR", {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(receivedAt));
  const what = text ? `"${text.length > 80 ? `${text.slice(0, 77)}...` : text}"` : "um arquivo";
  return `Só agora consegui ler ${what}, que você mandou às ${time}. Não fiz nada ainda. Se ainda quiser, confira se já não foi feito e envie de novo.`;
}
