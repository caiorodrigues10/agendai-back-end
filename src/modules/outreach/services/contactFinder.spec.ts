import { describe, expect, it } from "vitest";
import { pickContacts, STATES } from "./contactFinder";

const run = (tags: Record<string, string>) => pickContacts([{ tags }]);

describe("robô de contatos", () => {
  it("separa barbearia de manicure e guarda só celular", () => {
    expect(run({ shop: "hairdresser", name: "Barbearia do Zé", phone: "+55 11 98888-7777" })).toEqual([
      { phone: "5511988887777", category: "global", name: "Barbearia do Zé" },
    ]);
    expect(run({ shop: "beauty", beauty: "nails;spa", "contact:whatsapp": "https://wa.me/5531977776666?text=oi" })[0]).toMatchObject({
      phone: "5531977776666",
      category: "cat-nailstudio",
    });
    expect(run({ shop: "hairdresser", hairdresser: "barber", phone: "+55 11 3333-4444;+55 11 97777-1111" })[0]?.phone).toBe("5511977771111");
  });

  it("separa os salões sem ramo no nome e ignora fixo e sem telefone", () => {
    expect(run({ shop: "hairdresser", name: "Salão da Ana", phone: "11988887777" })[0]?.category).toBe("cat-hairsalon");
    expect(run({ shop: "hairdresser", name: "Barbearia Fixa", phone: "1133334444" })).toEqual([]);
    expect(run({ shop: "beauty", name: "Esmalteria" })).toEqual([]);
  });

  it("cobre os 27 estados sem repetir", () => {
    expect(new Set(STATES).size).toBe(27);
  });
});
