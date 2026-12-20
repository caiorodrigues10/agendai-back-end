/// <reference types="vitest/globals" />

import { findByIdOrName, findByName } from "./helpers";

describe("resolução de registros do owner bot", () => {
  it("mantém como ambíguos os nomes com a mesma pontuação máxima", () => {
    const match = findByName(
      [
        { id: "client-1", name: "Maria Silva" },
        { id: "client-2", name: "Maria Souza" },
      ],
      "Maria",
      (item) => item.name
    );

    expect(match?.ambiguousItems.map((item) => item.id)).toEqual(["client-1", "client-2"]);
  });

  it("não troca um id explícito por outro registro parecido", () => {
    const match = findByIdOrName(
      [
        { id: "client-1", name: "Maria" },
        { id: "client-2", name: "Maria" },
      ],
      "client-3",
      "Maria",
      (item) => item.name
    );

    expect(match).toBeUndefined();
  });
});
