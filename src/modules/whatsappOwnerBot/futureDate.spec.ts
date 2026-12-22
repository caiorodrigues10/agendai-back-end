import { describe, expect, it } from "vitest";
import { parseOwnerBotFutureDate } from "./dateParser";

describe("data para marcar horário", () => {
  it.each([
    ["02/01", "2027-01-02"],
    ["2 de janeiro", "2027-01-02"],
    ["28 de dezembro", "2026-12-28"],
    ["dia 28", "2026-12-28"],
    ["dia 5", "2027-01-05"],
    ["20/12", "2026-12-20"],
    ["02/01/2027", "2027-01-02"],
    ["amanhã", "2026-12-23"],
    ["31/02", null],
  ])("%s", (text, date) => {
    expect(parseOwnerBotFutureDate(text, "2026-12-22")).toBe(date);
  });
});
