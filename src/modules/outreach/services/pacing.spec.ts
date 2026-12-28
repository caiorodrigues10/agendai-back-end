import { describe, expect, it } from "vitest";
import { paceMs } from "./pacing";
import { getOutreachConfig } from "./outreachConfig";

const base = { ...getOutreachConfig(), windowEndHour: 18, utcOffsetHours: -3 };
const nine = new Date("2026-12-28T12:00:00Z"); // 09:00 em Brasília
const minutes = (dailyLimit: number, windowEndHour = 18, sent = 1) =>
  paceMs({ ...base, dailyLimit, windowEndHour }, nine, sent) / 60_000;

describe("intervalo automático", () => {
  it("encurta com mais limite e alonga com mais horas", () => {
    expect(minutes(20)).toBeCloseTo(27, 1);
    expect(minutes(78)).toBeCloseTo(6.92, 1);
    expect(minutes(78, 21)).toBeCloseTo(9.23, 1);
  });
  it("nunca fica abaixo de 1 minuto", () => {
    expect(minutes(1000)).toBe(1);
  });
  it("distribui o limite inteiro dentro do horário", () => {
    const cfg = { ...base, dailyLimit: 78 };
    let at = nine;
    for (let sent = 1; sent < 78; sent++) at = new Date(at.getTime() + paceMs(cfg, at, sent));
    expect(at.getTime()).toBeLessThan(new Date("2026-12-28T21:00:00Z").getTime());
  });
});
