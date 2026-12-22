import { describe, expect, it } from "vitest";
import { splitOwnerBotTime } from "./dateParser";

describe("dia e hora misturados", () => {
  it.each([
    ["Hoje as 5:00", "05:00"],
    ["amanhã às 14h", "14:00"],
    ["sexta 5 da tarde", "17:00"],
    ["amanhã 10 horas", "10:00"],
    ["28/10 às 9 e meia", "09:30"],
    ["amanhã meio-dia", "12:00"],
    ["28/10 14:30", "14:30"],
    ["às 8 da noite", "20:00"],
    ["amanhã 14hs", "14:00"],
    ["amanhã 14hrs", "14:00"],
    ["hj 10h", "10:00"],
    ["amanhã 25h", null],
    ["amanhã 10:75", null],
    ["28/10", null],
    ["amanhã", null],
    ["dia 10/11", null],
  ])("%s", (text, time) => {
    expect(splitOwnerBotTime(text).time).toBe(time);
  });
});
