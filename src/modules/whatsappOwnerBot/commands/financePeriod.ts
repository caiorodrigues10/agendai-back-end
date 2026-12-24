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
