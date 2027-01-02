import { describe, expect, it } from "vitest";
import { sameQueue } from "./queueArea";

const line = [
  { id: "unha", serviceArea: null },
  { id: "cilios", serviceArea: "LASH" },
  { id: "pe", serviceArea: "NAILS" },
];

describe("fila por modalidade", () => {
  it("junta o serviço sem modalidade à principal do salão", () => {
    expect(sameQueue(line, "NAILS", "NAIL_STUDIO").map((i) => i.id)).toEqual(["unha", "pe"]);
    expect(sameQueue(line, "LASH", "NAIL_STUDIO").map((i) => i.id)).toEqual(["cilios"]);
  });

  it("mantém uma fila só quando ninguém tem modalidade", () => {
    const plain = [{ serviceArea: null }, { serviceArea: undefined }];
    expect(sameQueue(plain, null, "BARBERSHOP")).toHaveLength(2);
  });
});
