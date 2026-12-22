import { describe, expect, it } from "vitest";
import { isAmbiguousWhen } from "./dateParser";

describe("frases que pedem confirmação", () => {
  it.each([
    "não quero amanhã, quero sexta 10h",
    "amanhã não, sexta",
    "10h ou 11h",
    "sexta ou sábado",
    "depois das 14h",
    "antes das 18h",
    "entre 10h e 11h",
    "hoje 10h amanhã 11h",
  ])("pergunta de novo: %s", (text) => {
    expect(isAmbiguousWhen(text)).toBe(true);
  });

  it.each([
    "amanhã às 10", "depois de amanhã 10h", "sexta 5 da tarde", "28/10 14:30",
    "dia 28 às 9 e meia", "28 de dezembro 10h", "segunda-feira 15h", "17", "não",
  ])("segue direto: %s", (text) => {
    expect(isAmbiguousWhen(text)).toBe(false);
  });
});
