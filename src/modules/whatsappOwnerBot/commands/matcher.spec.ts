import { describe, expect, it } from "vitest";
import { matchOwnerBotCommand } from "./matcher";
import type { OwnerBotCommand } from "./types";

function fakeCommand(
  id: string,
  triggers: RegExp[],
  keywords: string[]
): OwnerBotCommand {
  return {
    id,
    category: "OPERACAO",
    risk: "READ",
    triggers,
    keywords,
    description: id,
    examples: ["exemplo"],
    async run() {
      return { text: "" };
    },
  };
}

describe("matcher do Owner Bot", () => {
  it("não escolhe silenciosamente um comando em empate exato", () => {
    const commands = [
      fakeCommand("test.exato.b", [/^abrir loja$/], ["abrir"]),
      fakeCommand("test.exato.a", [/^abrir loja$/], ["abrir"]),
    ];

    const match = matchOwnerBotCommand("abrir loja", commands, null);

    expect(match.best).toBeUndefined();
    expect(match.alternatives.map((item) => item.command.id)).toEqual([
      "test.exato.a",
      "test.exato.b",
    ]);
  });

  it("usa a melhor palavra-chave no fallback fuzzy", () => {
    const commands = [
      fakeCommand("test.fuzzy.secundario", [/^nunca$/], ["faturamento"]),
      fakeCommand("test.fuzzy.principal", [/^nunca$/], ["faturamento", "caixa"]),
    ];

    const match = matchOwnerBotCommand("faturmento caixa", commands, null);

    expect(match.best?.command.id).toBe("test.fuzzy.principal");
    expect(match.best?.score).toBeGreaterThan(0.66);
  });

  it("não escolhe silenciosamente um comando em empate fuzzy", () => {
    const commands = [
      fakeCommand("test.fuzzy.b", [/^nunca$/], ["faturamento"]),
      fakeCommand("test.fuzzy.a", [/^nunca$/], ["faturamento"]),
    ];

    const match = matchOwnerBotCommand("faturmento", commands, null);

    expect(match.best).toBeUndefined();
    expect(match.alternatives.map((item) => item.command.id)).toEqual([
      "test.fuzzy.a",
      "test.fuzzy.b",
    ]);
  });
});
