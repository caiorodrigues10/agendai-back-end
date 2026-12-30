import { describe, expect, it } from "vitest";
import { pickNumberForClient } from "./platformNumbers";

describe("Número do lembrete ao cliente", () => {
  const numbers = ["p-bot2", "p-bot3"];

  it("sem número extra, não escolhe nenhum", () => {
    expect(pickNumberForClient("5511999999999", [])).toBeUndefined();
  });

  it("mantém o cliente no mesmo número, com ou sem o nono dígito", () => {
    expect(pickNumberForClient("5511999999999", numbers)).toBe(pickNumberForClient("551199999999", numbers));
  });

  it("divide os clientes entre os números", () => {
    const used = new Set(Array.from({ length: 50 }, (_, i) => pickNumberForClient(`55119${80000000 + i}`, numbers)));
    expect(used.size).toBe(2);
  });
});
