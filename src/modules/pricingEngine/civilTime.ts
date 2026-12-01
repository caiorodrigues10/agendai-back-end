/**
 * Data/hora civil no fuso do salão (America/Sao_Paulo).
 *
 * Toda condição de promoção (dia da semana, janela de horário, virada de dia)
 * é avaliada no fuso **do salão**, nunca em UTC: um agendamento das 23:30 de
 * uma sexta é sexta às 23:30 — mesmo que o servidor esteja em UTC.
 */

export const SHOP_TIMEZONE = 'America/Sao_Paulo';

const WEEKDAY_BY_SHORT: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

/** Partes civis (data + hora) de um instante no fuso do salão. */
export interface CivilDateTime {
  year: number;
  month: number;
  day: number;
  /** 0=domingo … 6=sábado. */
  weekday: number;
  /** Minutos desde 00:00. */
  minutes: number;
  /** "YYYY-MM-DD". */
  ymd: string;
}

/**
 * Converte um instante em data/hora civil do fuso do salão.
 *
 * A técnica é montar a data civil como UTC (em vez de usar `getDay()`/`getHours()`
 * do fuso do servidor) — assim o dia da semana e a hora são os **do salão**.
 */
export function getCivilDateTime(date: Date, timezone: string = SHOP_TIMEZONE): CivilDateTime {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
    hour12: false,
  }).formatToParts(date);

  const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? '0';
  const year = Number(get('year'));
  const month = Number(get('month'));
  const day = Number(get('day'));
  // `hour12: false` pode devolver "24" à meia-noite em alguns runtimes.
  const rawHour = Number(get('hour'));
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number(get('minute'));
  const weekday = WEEKDAY_BY_SHORT[get('weekday')] ?? new Date(Date.UTC(year, month - 1, day)).getUTCDay();

  return {
    year,
    month,
    day,
    weekday,
    minutes: hour * 60 + minute,
    ymd: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
  };
}

/**
 * O instante está dentro da janela `[startMinutes, endMinutes]`?
 *
 * Janela que **vira o dia** (ex.: 22:00 → 02:00) é suportada: início maior
 * que o fim significa "da noite de um dia até a madrugada do dia seguinte".
 */
export function isWithinTimeWindow(
  minutes: number,
  startMinutes: number | null,
  endMinutes: number | null
): boolean {
  if (startMinutes === null && endMinutes === null) return true;
  if (startMinutes === null) return minutes <= (endMinutes as number);
  if (endMinutes === null) return minutes >= startMinutes;
  if (startMinutes <= endMinutes) return minutes >= startMinutes && minutes <= endMinutes;
  // Virada de dia: 22:00–02:00 vale das 22:00 às 23:59 e das 00:00 às 02:00.
  return minutes >= startMinutes || minutes <= endMinutes;
}

/** O dia da semana está na lista? Lista vazia = todos os dias. */
export function isWithinWeekdays(weekday: number, weekdays: number[]): boolean {
  if (!weekdays || weekdays.length === 0) return true;
  return weekdays.includes(weekday);
}
