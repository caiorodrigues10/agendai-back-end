import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";
import timezone from "dayjs/plugin/timezone";
import { shopDateKey, shopDayRange, shopMonthRange } from "@/modules/financial/ledger/shopTime";
import { normalizeText } from "../dateParser";
import { periodOrDefault, shortDate } from "./helpers";
import type { OwnerBotCommandContext, OwnerBotEntities, OwnerBotPeriod } from "./types";

dayjs.extend(utc);
dayjs.extend(timezone);

const MONTHS = [
  "janeiro",
  "fevereiro",
  "marco",
  "abril",
  "maio",
  "junho",
  "julho",
  "agosto",
  "setembro",
  "outubro",
  "novembro",
  "dezembro",
];
const WEEKDAYS = ["domingo", "segunda", "terca", "quarta", "quinta", "sexta", "sabado"];

export const INVALID_DATE_MESSAGE = "Não entendi essa data. Envie, por exemplo, 20/12.";

const RANGE_SIDE = `(\\d{1,2})(?:\\/(\\d{1,2})(?:\\/(\\d{4}|\\d{2}))?| de (${MONTHS.join("|")})(?: de (\\d{4}))?)?`;
const DATE_RANGE = new RegExp(
  `(?:\\bentre (?:os dias |o dia |dia )?${RANGE_SIDE} e |(?:\\b(?:do dia|dia) )?\\b${RANGE_SIDE} (?:a|ao|ate) )(?:o )?(?:dia )?${RANGE_SIDE}(?![\\d/:h])`
);
const monthNumber = (name?: string) => (name ? MONTHS.indexOf(name) + 1 : undefined);

const pad = (value: number) => String(value).padStart(2, "0");

/**
 * Período das consultas financeiras. Diferente da agenda, aqui uma data sem
 * mês ou ano ("dia 20", "sexta") é sempre a mais recente que já passou.
 * Devolve `null` quando a data citada não existe (ex.: 31/02).
 */
export function financePeriod(
  entities: OwnerBotEntities,
  ctx: OwnerBotCommandContext,
  fallback: "day" | "week" | "month"
): OwnerBotPeriod | null {
  const text = normalizeText(entities.raw ?? "");
  const zone = ctx.timezone;
  const today = shopDateKey(ctx.now, zone);
  const todayUtc = dayjs.utc(today);

  const range = (from: string, to: string) => ({
    from: shopDayRange(from, zone).start,
    to: shopDayRange(to, zone).end,
  });
  const day = (key: string): OwnerBotPeriod => {
    const ago = todayUtc.diff(dayjs.utc(key), "day");
    const full = key.slice(0, 4) === today.slice(0, 4);
    const label =
      ["hoje", "ontem", "anteontem"][ago] ??
      (full ? shortDate(key) : `${shortDate(key)}/${key.slice(0, 4)}`);
    return { kind: "day", label, ...range(key, key) };
  };
  const build = (year: number, month: number, date: number): string | null => {
    const key = `${year}-${pad(month)}-${pad(date)}`;
    return dayjs.utc(key).format("YYYY-MM-DD") === key ? key : null;
  };

  // "de 10/12 a 15/12", "do dia 10 ao dia 15", "de 10 a 15 de dezembro".
  const between = text.match(DATE_RANGE);
  if (between) {
    const found = between[0];
    const groups = between.slice(1);
    const [startDay, startNum, startYear, startName, startNameYear] = groups[0]
      ? groups.slice(0, 5)
      : groups.slice(5, 10);
    const [endDay, endNum, endYear, endName, endNameYear] = groups.slice(10);
    const startMonth = startNum ? Number(startNum) : monthNumber(startName);
    const endMonth = endNum ? Number(endNum) : monthNumber(endName);
    // Sem mês nem "dia", os números podem ser outra coisa ("de 2 a 3").
    if (startMonth || endMonth || /\bdia\b/.test(found)) {
      const year = (typed?: string) =>
        typed ? (typed.length === 2 ? 2000 + Number(typed) : Number(typed)) : undefined;
      const typedStart = year(startYear ?? startNameYear);
      const typedEnd = year(endYear ?? endNameYear);
      // Mês que falta: o outro lado; sem nenhum, o mês mais recente que serve.
      let month = endMonth ?? startMonth;
      let endsYear = typedEnd ?? todayUtc.year();
      if (!month) {
        month = todayUtc.month() + 1;
        if (Number(startDay) > todayUtc.date()) {
          month = month === 1 ? 12 : month - 1;
          if (month === 12) endsYear -= 1;
        }
      }
      let firstMonth = startMonth ?? month;
      if (!startMonth && Number(startDay) > Number(endDay)) {
        firstMonth = month === 1 ? 12 : month - 1;
      }
      // "28/12 a 05/01" começa no ano anterior ao do fim.
      let startsYear = typedStart ?? (firstMonth > month ? endsYear - 1 : endsYear);
      let from = build(startsYear, firstMonth, Number(startDay));
      if (from && from > today && !typedStart && !typedEnd) {
        startsYear -= 1;
        endsYear -= 1;
        from = build(startsYear, firstMonth, Number(startDay));
      }
      const to = build(endsYear, month, Number(endDay));
      if (!from || !to || from > to) return null;
      const show = (key: string) =>
        key.slice(0, 4) === today.slice(0, 4)
          ? shortDate(key)
          : `${shortDate(key)}/${key.slice(0, 4)}`;
      return { kind: "range", label: `${show(from)} a ${show(to)}`, ...range(from, to) };
    }
  }

  const numeric = text.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?\b/);
  const named = text.match(
    new RegExp(`\\b(\\d{1,2}) de (${MONTHS.join("|")})(?: de (\\d{4}))?\\b`)
  );
  const explicit = numeric ?? named;
  if (explicit) {
    const date = Number(explicit[1]);
    const month = numeric ? Number(explicit[2]) : MONTHS.indexOf(explicit[2]) + 1;
    const typed = explicit[3] ? Number(explicit[3]) : undefined;
    let year = typed === undefined ? todayUtc.year() : typed < 100 ? typed + 2000 : typed;
    let key = build(year, month, date);
    if (typed === undefined && key && key > today) key = build(--year, month, date);
    return key ? day(key) : null;
  }

  const monthDay = text.match(/\bdia (\d{1,2})\b/);
  if (monthDay) {
    const date = Number(monthDay[1]);
    let month = todayUtc.startOf("month");
    if (/\bmes (passado|anterior)\b/.test(text) || date > todayUtc.date()) {
      month = month.subtract(1, "month");
    }
    const key = build(month.year(), month.month() + 1, date);
    return key ? day(key) : null;
  }

  const lastWeek = /\bsemana (passada|anterior)\b/.test(text);
  const weekday = WEEKDAYS.findIndex((name) =>
    new RegExp(`\\b${name}(?:[- ]feira)?\\b`).test(text)
  );
  if (weekday >= 0) {
    let date = todayUtc.subtract((todayUtc.day() - weekday + 7) % 7, "day");
    if (lastWeek) date = todayUtc.startOf("week").subtract(1, "week").add(weekday, "day");
    else if (date.isSame(todayUtc) && /\bpassad[oa]\b/.test(text)) date = date.subtract(7, "day");
    return day(date.format("YYYY-MM-DD"));
  }

  if (/\b(7|sete) dias\b/.test(text)) {
    const from = todayUtc.subtract(6, "day").format("YYYY-MM-DD");
    return { kind: "range", label: "últimos 7 dias", ...range(from, today) };
  }

  const monthName = text.match(new RegExp(`\\b(?:de|em|mes de) (${MONTHS.join("|")})\\b`));
  if (monthName) {
    const month = MONTHS.indexOf(monthName[1]) + 1;
    const year = month > todayUtc.month() + 1 ? todayUtc.year() - 1 : todayUtc.year();
    const monthKey = `${year}-${pad(month)}`;
    const bounds = shopMonthRange(monthKey, zone);
    const name = month === 3 ? "março" : MONTHS[month - 1];
    return {
      kind: "month",
      label: `${name}/${year}`,
      from: bounds.start,
      to: bounds.end,
      monthKey,
    };
  }

  const period = periodOrDefault(entities, ctx, fallback);
  if (period.kind !== "week") return period;
  // A semana vai de domingo a sábado; as datas na resposta evitam dúvida.
  const from = shortDate(shopDateKey(period.from, zone));
  const to = shortDate(shopDateKey(period.to, zone));
  return { ...period, label: `${period.label}, ${from} a ${to}` };
}

/**
 * Dia civil como `Date` à meia-noite do servidor: é o formato que os use cases
 * de caixa e fechamento esperam (eles leem dia/mês/ano locais da data).
 */
export function calendarDate(isoDate: string): Date {
  const [year, month, date] = isoDate.split("-").map(Number);
  return new Date(year, month - 1, date);
}
