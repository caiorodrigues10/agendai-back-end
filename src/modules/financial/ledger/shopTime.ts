import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";
import timezone from "dayjs/plugin/timezone";
import { prisma } from "@/libs/prismaClient";
import { DEFAULT_SHOP_TIMEZONE } from "@/shared/utils/dateUtils";

dayjs.extend(utc);
dayjs.extend(timezone);

export { DEFAULT_SHOP_TIMEZONE };

/** Fuso do salão; `Barbershop.timezone` sempre existe no schema, com este default. */
export async function getShopTimezone(barbershopId: string): Promise<string> {
  try {
    const shop = await prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: { timezone: true },
    });
    return shop?.timezone || DEFAULT_SHOP_TIMEZONE;
  } catch {
    return DEFAULT_SHOP_TIMEZONE;
  }
}

/**
 * Converte uma Date enviada pelo front na data de calendário que ela representa.
 * O front monta datas como `new Date(yyyy, mm, dd)` (meia-noite local), então os
 * getters locais preservam o dia intencionado mesmo quando o servidor não está
 * em America/Sao_Paulo.
 */
export function calendarDateKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** Limites [start, end) de um dia de calendário no fuso do salão. */
export function shopDayRange(calendarDate: string, timezone: string): { start: Date; end: Date } {
  const start = dayjs.tz(`${calendarDate} 00:00:00`, timezone);
  return { start: start.toDate(), end: start.add(1, "day").subtract(1, "millisecond").toDate() };
}

/** Limites [start, end] de um mês (YYYY-MM) no fuso do salão. */
export function shopMonthRange(period: string, timezone: string): { start: Date; end: Date } {
  const start = dayjs.tz(`${period}-01 00:00:00`, timezone);
  return { start: start.toDate(), end: start.add(1, "month").subtract(1, "millisecond").toDate() };
}

/** Dia de calendário (YYYY-MM-DD) em que o instante cai no fuso do salão. */
export function shopDateKey(instant: Date, timezone: string): string {
  return dayjs(instant).tz(timezone).format("YYYY-MM-DD");
}

/** Mês (YYYY-MM) em que o instante cai no fuso do salão. */
export function shopMonthKey(instant: Date, timezone: string): string {
  return dayjs(instant).tz(timezone).format("YYYY-MM");
}

/** "Hoje" no fuso do salão. */
export function shopToday(timezone: string): string {
  return dayjs().tz(timezone).format("YYYY-MM-DD");
}

/**
 * Instante absoluto de um horário do salão (dia civil `YYYY-MM-DD` + `HH:mm`)
 * interpretado no fuso informado. Devolve `null` quando os dados não formam
 * uma data/hora válida — o chamador decide o que fazer nesse caso.
 */
export function shopDateTimeInstant(
  calendarDate: string,
  time: string,
  timezone: string,
): Date | null {
  const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(calendarDate.trim());
  const clock = /^(\d{1,2}):(\d{2})/.exec(time.trim());
  if (!date || !clock) return null;

  const hour = Number(clock[1]);
  const minute = Number(clock[2]);
  if (hour > 23 || minute > 59) return null;

  const zone = timezone?.trim() || DEFAULT_SHOP_TIMEZONE;
  const local = `${date[1]}-${date[2]}-${date[3]} ${String(hour).padStart(2, "0")}:${minute}`;
  try {
    const parsed = dayjs.tz(local, zone);
    return parsed.isValid() ? parsed.toDate() : null;
  } catch {
    // Fuso inválido no banco: cai no default do produto.
    const fallback = dayjs.tz(local, DEFAULT_SHOP_TIMEZONE);
    return fallback.isValid() ? fallback.toDate() : null;
  }
}
