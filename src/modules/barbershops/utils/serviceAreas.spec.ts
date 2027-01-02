import { describe, expect, it } from "vitest";
import { fitsAreaHours, unionWeek, attendsAreas, staffAreaWhere } from "./serviceAreas";

const week = (openTime: string, closeTime: string, closed: number[] = []) =>
  Array.from({ length: 7 }, (_, dayOfWeek) => ({
    dayOfWeek,
    isOpen: !closed.includes(dayOfWeek),
    openTime,
    closeTime,
  }));

describe("modalidades do salão", () => {
  it("o horário geral cobre todas as modalidades", () => {
    const union = unionWeek([
      { area: "HAIR", schedule: week("09:00", "18:00", [0, 1]) },
      { area: "NAILS", schedule: week("08:00", "17:00", [0]) },
    ]);
    expect(union[0].isOpen).toBe(false);
    expect(union[1]).toMatchObject({ openTime: "08:00", closeTime: "17:00" });
    expect(union[2]).toMatchObject({ openTime: "08:00", closeTime: "18:00" });
  });

  it("recusa horário fora da modalidade", () => {
    const rows = week("13:00", "18:00", [1]);
    expect(fitsAreaHours(rows, 2, 13 * 60, 60)).toBe(true);
    expect(fitsAreaHours(rows, 2, 9 * 60, 60)).toBe(false);
    expect(fitsAreaHours(rows, 1, 14 * 60, 60)).toBe(false);
    expect(fitsAreaHours([], 1, 9 * 60, 60)).toBe(true);
  });
});

describe("profissionais por modalidade", () => {
  it("sem marcação atende tudo; com marcação só o que marcou", () => {
    expect(attendsAreas([], ["LASH"])).toBe(true);
    expect(attendsAreas(["NAILS"], ["NAILS", null])).toBe(true);
    expect(attendsAreas(["NAILS"], ["NAILS", "HAIR"])).toBe(false);
    expect(staffAreaWhere([null])).toEqual({});
  });
});
