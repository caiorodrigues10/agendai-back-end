import { describe, expect, it } from "vitest";
import { paceMs } from "./pacing";

const minutes = (dailyLimit: number, windowStartHour = 7, windowEndHour = 22) =>
  paceMs({ dailyLimit, windowStartHour, windowEndHour }) / 60_000;

describe("intervalo automático", () => {
  it("usa o horário inteiro dividido pelo limite", () => {
    expect(minutes(47)).toBeCloseTo(19.15, 1);
    expect(minutes(78)).toBeCloseTo(11.54, 1);
    expect(minutes(47, 9, 18)).toBeCloseTo(11.49, 1);
  });
  it("nunca fica abaixo de 1 minuto", () => {
    expect(minutes(5000)).toBe(1);
  });
});
