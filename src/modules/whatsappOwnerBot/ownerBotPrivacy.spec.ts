import { describe, expect, it } from "vitest";
import {
  ownerBotSafeLogError,
  sanitizeOwnerBotEntities,
  sanitizeOwnerBotText,
} from "./ownerBotPrivacy";

describe("ownerBotPrivacy", () => {
  it("remove CPF, CNPJ, telefone e e-mail de uma frase", () => {
    const text =
      "Ligar para (11) 98765-4321, cpf 123.456.789-09, cnpj 12.345.678/0001-90 e maria@exemplo.com";

    const sanitized = sanitizeOwnerBotText(text);

    expect(sanitized).not.toContain("123.456.789-09");
    expect(sanitized).not.toContain("12345678909");
    expect(sanitized).not.toContain("12.345.678/0001-90");
    expect(sanitized).not.toContain("12345678000190");
    expect(sanitized).not.toContain("(11) 98765-4321");
    expect(sanitized).not.toContain("987654321");
    expect(sanitized).not.toContain("maria@exemplo.com");
    expect(sanitized).toContain("[REDACTED_CPF]");
    expect(sanitized).toContain("[REDACTED_CNPJ]");
    expect(sanitized).toContain("[REDACTED_PHONE]");
    expect(sanitized).toContain("[REDACTED_EMAIL]");
  });

  it.each(["11 987654321", "(11)987654321", "11-987654321", "011 98765-4321", "11987654321"])(
    "remove o telefone não canônico %s",
    (phone) => {
      const sanitized = sanitizeOwnerBotText(`Ligar para ${phone}`);

      expect(sanitized).not.toContain(phone);
      expect(sanitized).not.toMatch(/\d{10,11}/);
      expect(sanitized).toContain("[REDACTED_");
    }
  );

  it.each([
    ["123.456.789-09", "12345678909"],
    ["12.345.678/0001-90", "12345678000190"],
  ])("remove documentos com e sem separadores (%s)", (formatted, compact) => {
    const sanitized = sanitizeOwnerBotText(`documento ${formatted} / ${compact}`);

    expect(sanitized).not.toContain(formatted);
    expect(sanitized).not.toContain(compact);
    expect(sanitized).toContain("[REDACTED_");
  });

  it("sanitiza entidades aninhadas sem alterar chaves", () => {
    const entities = sanitizeOwnerBotEntities({
      raw: "falar com maria@exemplo.com",
      client: { phone: "11987654321" },
      nested: [{ document: "12345678909" }],
    });

    expect(entities.raw).toBe("falar com [REDACTED_EMAIL]");
    expect(entities.client).toEqual({ phone: "[REDACTED_PHONE]" });
    expect(entities.nested).toEqual([{ document: "[REDACTED_CPF]" }]);
  });

  it("não expõe PII em erros de log", () => {
    const safe = ownerBotSafeLogError(
      new Error("falha ao enviar para maria@exemplo.com / 11987654321")
    );

    expect(safe.message).not.toContain("maria@exemplo.com");
    expect(safe.message).not.toContain("11987654321");
    expect(safe.message).not.toContain("falha ao enviar");
    expect(safe.message.length).toBeLessThanOrEqual(300);
  });
});
