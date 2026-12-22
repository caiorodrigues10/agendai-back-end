/// <reference types="vitest/globals" />
import { expandCalendarBlocks } from "./calendarBlocks";

const TZ = "America/Sao_Paulo";
const at = (value: string) => new Date(`${value}:00-03:00`);
const day = (date: string) => [at(`${date}T00:00`), at(`${date}T23:59`)] as const;
const block = (recurrence: "NONE" | "DAILY" | "WEEKLY" | "MONTHLY", start: string, end: string, until?: string) => ({
  staffId: null,
  startAt: at(start),
  endAt: at(end),
  recurrence,
  recurrenceUntil: until ? at(until) : null,
});
const count = (b: ReturnType<typeof block>, date: string) =>
  expandCalendarBlocks([b], ...day(date), TZ).length;

describe("expandCalendarBlocks", () => {
  it("bloqueio de vários dias cobre os dias do meio", () => {
    const vacation = block("NONE", "2026-12-23T00:00", "2026-12-30T00:00");
    expect(count(vacation, "2026-12-26")).toBe(1);
    expect(count(vacation, "2026-12-31")).toBe(0);
  });

  it("repete todo dia até a data final", () => {
    const lunch = block("DAILY", "2026-10-01T12:00", "2026-10-01T13:00", "2026-12-31T23:00");
    const [hit] = expandCalendarBlocks([lunch], ...day("2026-12-22"), TZ);
    expect(hit.startAt).toEqual(at("2026-12-22T12:00"));
    expect(count(lunch, "2027-01-02")).toBe(0);
  });

  it("repete só no mesmo dia da semana", () => {
    const weekly = block("WEEKLY", "2026-12-01T09:00", "2026-12-01T10:00");
    expect(count(weekly, "2026-12-22")).toBe(1);
    expect(count(weekly, "2026-12-23")).toBe(0);
  });

  it("repete no mesmo dia do mês e pula mês sem o dia", () => {
    const monthly = block("MONTHLY", "2026-12-31T09:00", "2026-12-31T10:00");
    expect(count(monthly, "2027-01-31")).toBe(1);
    expect(count(monthly, "2027-02-28")).toBe(0);
  });
});
