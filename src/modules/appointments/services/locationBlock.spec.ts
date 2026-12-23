/// <reference types="vitest/globals" />
import { buildLocationBlock } from "./locationBlock";

describe("endereço nas mensagens ao cliente", () => {
  it("monta o endereço com o link do Google Maps já preenchido", () => {
    expect(buildLocationBlock("Rua A, 10", "São Paulo")).toBe(
      "\n\n📍 Endereço: Rua A, 10, São Paulo\n🗺️ Ver no mapa: https://www.google.com/maps/search/?api=1&query=Rua%20A%2C%2010%2C%20S%C3%A3o%20Paulo"
    );
  });

  it("não repete a cidade que já está no endereço", () => {
    expect(buildLocationBlock("Rua A, 10 - Sao Paulo", "São Paulo")).toContain(
      "Endereço: Rua A, 10 - Sao Paulo\n"
    );
  });

  it("fica vazio sem endereço cadastrado", () => {
    expect(buildLocationBlock(null, "São Paulo")).toBe("");
    expect(buildLocationBlock("  ")).toBe("");
  });
});
