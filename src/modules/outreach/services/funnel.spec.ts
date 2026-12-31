import { describe, expect, it } from "vitest";
import { levelOf, mergeSignals, signalOf } from "./funnel";

describe("funil de contatos", () => {
  it("o CNPJ não conta: sozinho não confirma nem sobe o nível", () => {
    expect(levelOf(["receita"])).toBe(1);
    expect(levelOf(["overture"])).toBe(2);
    expect(levelOf(["overture", "receita"])).toBe(2);
  });

  it("duas fontes ou um sinal forte viram certeira", () => {
    expect(levelOf(["osm", "overture"])).toBe(3);
    expect(levelOf(["overture", "overture_forte"])).toBe(3);
    expect(levelOf(["site"])).toBe(3);
  });

  it("fechado vence qualquer sinal", () => {
    expect(levelOf(["site", "receita", "fechado"])).toBe(0);
  });

  it("junta sinais sem repetir", () => {
    expect(mergeSignals(["receita"], [signalOf("Overture Maps")])).toEqual(["overture", "receita"]);
    expect(mergeSignals(["osm"], [signalOf("OpenStreetMap SP")])).toBeNull();
  });
});
