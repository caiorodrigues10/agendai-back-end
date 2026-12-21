import { describe, expect, it } from "vitest";
import { resolveListChoice } from "./listChoice";

const services = ["Barba", "Corte", "Corte + barba", "Pigmentação de barba", "Sobrancelha"];
const pick = (text: string) => resolveListChoice(text, services, (s) => s);

describe("resolveListChoice", () => {
  it.each([
    ["2", "Corte"],
    ["Corte", "Corte"],
    ["barba", "Barba"],
    ["corte e barba", "Corte + barba"],
    ["quero corte", "Corte"],
    ["pigmentacao", "Pigmentação de barba"],
    ["sombrancelha", "Sobrancelha"],
  ])("%s → %s", (text, expected) => {
    expect(pick(text)).toMatchObject({ status: "ok", item: expected });
  });

  it("pede para especificar quando há mais de uma opção", () => {
    expect(resolveListChoice("corte", ["Corte masculino", "Corte infantil"], (s) => s))
      .toEqual({ status: "ambiguous", indexes: [1, 2] });
  });

  it("não inventa opção", () => {
    expect(pick("manicure").status).toBe("none");
    expect(pick("9").status).toBe("none");
  });
});
