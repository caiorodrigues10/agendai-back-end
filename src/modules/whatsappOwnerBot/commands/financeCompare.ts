import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";
import { shopDateKey, shopDayRange } from "@/modules/financial/ledger/shopTime";
import { normalizeText } from "../dateParser";
import { shortDate } from "./helpers";
import { formatBRL, formatPercent } from "./money";
import type { OwnerBotCommandContext, OwnerBotCommandOutcome } from "./types";

dayjs.extend(utc);

type Side = { label: string; from: string; to: string };

/**
 * Comparativo de dias e semanas. Devolve `null` quando o pedido é por mês,
 * que continua vindo da tendência de lucro.
 */
export async function compareShortPeriods(
  ctx: OwnerBotCommandContext,
  raw: string
): Promise<OwnerBotCommandOutcome | null> {
  const text = normalizeText(raw);
  if (/\d{1,2}\/\d{1,2}|\bdia \d{1,2}\b/.test(text)) {
    return {
      text: "Comparo hoje com ontem, semana com semana ou mês com mês. Para datas específicas, peça o faturamento de cada intervalo.",
      suggestions: ["comparar com a semana passada"],
    };
  }

  const today = dayjs.utc(shopDateKey(ctx.now, ctx.timezone));
  const key = (date: dayjs.Dayjs) => date.format("YYYY-MM-DD");
  const span = (name: string, from: dayjs.Dayjs, to: dayjs.Dayjs): Side => {
    const start = shortDate(key(from));
    const dates = from.isSame(to) ? start : `${start} a ${shortDate(key(to))}`;
    return { label: `${name} (${dates})`, from: key(from), to: key(to) };
  };

  let current: Side;
  let previous: Side;
  if (/\bsemanas?\b/.test(text)) {
    const sunday = today.startOf("week");
    const week = (back: number) => sunday.subtract(back, "week");
    if (/\bretrasada\b/.test(text)) {
      current = span("Semana passada", week(1), week(1).add(6, "day"));
      previous = span("Semana retrasada", week(2), week(2).add(6, "day"));
    } else {
      // Semana em andamento contra o mesmo trecho da anterior.
      current = span("Esta semana", sunday, today);
      previous = span("Semana passada", week(1), today.subtract(1, "week"));
    }
  } else if (/\b(hoje|ontem|anteontem)\b/.test(text)) {
    const back = /\banteontem\b/.test(text) ? 1 : 0;
    const names = ["Hoje", "Ontem", "Anteontem"];
    const day = (ago: number) =>
      span(names[ago], today.subtract(ago, "day"), today.subtract(ago, "day"));
    current = day(back);
    previous = day(back + 1);
  } else {
    return null;
  }

  const load = async (side: Side) =>
    (
      await ctx.actions.insights(ctx.actor.barbershopId, "7d", {
        from: shopDayRange(side.from, ctx.timezone).start,
        to: shopDayRange(side.to, ctx.timezone).end,
      })
    ).kpis;
  const [a, b] = await Promise.all([load(current), load(previous)]);

  const diff = a.revenue - b.revenue;
  const percent = b.revenue > 0 ? ` (${formatPercent((diff / b.revenue) * 100)})` : "";
  const line = (side: Side, kpis: typeof a) =>
    `${side.label}: ${formatBRL(kpis.revenue)} — ${kpis.completedServices} ${
      kpis.completedServices === 1 ? "atendimento" : "atendimentos"
    }, ticket ${formatBRL(kpis.avgTicket)}`;

  return {
    text: [
      `Faturamento de ${ctx.labels.servicePlural}:`,
      line(current, a),
      line(previous, b),
      `Diferença: ${diff >= 0 ? "+" : ""}${formatBRL(diff)}${percent}`,
    ].join("\n"),
    suggestions: ["comparar com o mês passado", "faturamento da semana"],
  };
}
