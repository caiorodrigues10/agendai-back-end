import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";
import timezonePlugin from "dayjs/plugin/timezone";

dayjs.extend(utc);
dayjs.extend(timezonePlugin);

export type CalendarBlockRow = {
  staffId: string | null;
  startAt: Date;
  endAt: Date;
  recurrence?: "NONE" | "DAILY" | "WEEKLY" | "MONTHLY" | null;
  recurrenceUntil?: Date | null;
};

export type BlockInterval = { staffId: string | null; startAt: Date; endAt: Date };

export const CALENDAR_BLOCK_SELECT = {
  staffId: true,
  startAt: true,
  endAt: true,
  recurrence: true,
  recurrenceUntil: true,
} as const;

/** Bloqueios que podem tocar o intervalo: os avulsos dentro dele e os que se repetem. */
export function calendarBlockWhere(from: Date, to: Date) {
  return {
    startAt: { lt: to },
    OR: [{ endAt: { gt: from } }, { recurrence: { not: "NONE" as const } }],
  };
}

/** Transforma cada bloqueio (avulso ou repetido) nas ocorrências que tocam [from, to). */
export function expandCalendarBlocks(
  blocks: CalendarBlockRow[],
  from: Date,
  to: Date,
  timezone: string
): BlockInterval[] {
  const result: BlockInterval[] = [];

  for (const block of blocks) {
    const { staffId, startAt, endAt, recurrence, recurrenceUntil } = block;
    const length = endAt.getTime() - startAt.getTime();
    const add = (start: Date) => {
      const end = new Date(start.getTime() + length);
      if (start < to && end > from) result.push({ staffId, startAt: start, endAt: end });
    };

    if (!recurrence || recurrence === "NONE") {
      add(startAt);
      continue;
    }

    const unit = recurrence === "DAILY" ? "day" : recurrence === "WEEKLY" ? "week" : "month";
    const first = dayjs(startAt).tz(timezone);
    const clock = first.format("HH:mm:ss");
    // Começa perto da janela em vez de percorrer todas as repetições desde o início.
    const earliest = dayjs(from.getTime() - length).tz(timezone);
    let step = Math.max(0, earliest.diff(first, unit) - 1);

    for (; ; step += 1) {
      const date = first.add(step, unit);
      const start = dayjs.tz(`${date.format("YYYY-MM-DD")} ${clock}`, timezone).toDate();
      if (start >= to) break;
      if (recurrenceUntil && start > recurrenceUntil) break;
      // Mensal no dia 31: meses sem esse dia são pulados.
      if (unit === "month" && date.date() !== first.date()) continue;
      add(start);
    }
  }

  return result;
}
