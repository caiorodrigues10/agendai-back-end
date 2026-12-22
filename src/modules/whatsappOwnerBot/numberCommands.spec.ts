import { describe, expect, it } from "vitest";
import { shopAllowsPhone } from "./authorizedPhones";
import { generateOwnerBotLinkCode } from "./linkCode";
import { parseNumberCommand } from "./numberCommands";

describe("números extras do assistente", () => {
  it("entende os comandos", () => {
    expect(parseNumberCommand("Números")).toEqual({ type: "LIST" });
    expect(parseNumberCommand("adicionar número 11 99999-9999")?.type).toBe("ADD");
    expect(parseNumberCommand("remover numero 11999999999")?.type).toBe("REMOVE");
    expect(parseNumberCommand("remover vinculo")).toBeNull();
    expect(parseNumberCommand("agendar")).toBeNull();
  });

  it("aceita principal e extra, recusa desconhecido", () => {
    const shop = {
      whatsapp: "11988887777",
      extraWhatsappNumbers: [{ normalizedPhone: "5511911112222" }],
    };
    expect(shopAllowsPhone(shop, "5511911112222")).toBe(true);
    expect(shopAllowsPhone(shop, "5511900000000")).toBe(false);
  });

  it("número desconectado não entra, mesmo sendo o principal", () => {
    const off = {
      whatsapp: "11988887777",
      extraWhatsappNumbers: [{ normalizedPhone: "5511988887777", disconnectedAt: new Date() }],
    };
    expect(shopAllowsPhone(off, "5511988887777")).toBe(false);
  });

  it("todo código de vínculo tem pelo menos um dígito", () => {
    for (let i = 0; i < 300; i += 1) expect(generateOwnerBotLinkCode()).toMatch(/\d/);
  });
});
