import { describe, expect, it } from "vitest";
import {
  maskOwnerBotPhone,
  sanitizeOwnerBotText,
  sanitizeOwnerBotValue,
} from "./privacy";

describe("privacidade do assistente (mascaramento)", () => {
  it("mascara CPF completo", () => {
    const text = "CPF do cliente: 123.456.789-01, ok?";
    expect(sanitizeOwnerBotText(text)).not.toContain("123.456.789-01");
    expect(sanitizeOwnerBotText(text)).toContain("***.***.***-**");
  });

  it("mascara CNPJ completo", () => {
    const text = "CNPJ 12.345.678/0001-90 da barbearia";
    const result = sanitizeOwnerBotText(text);
    expect(result).not.toContain("12.345.678/0001-90");
    expect(result).toContain("**.***.***/****-**");
  });

  it("mascara telefone formatado e solto sem expor DDD", () => {
    const formatted = sanitizeOwnerBotText("ligar para (11) 99999-8888");
    expect(formatted).not.toContain("99999-8888");
    expect(formatted).not.toContain("(11)");
    expect(formatted).toContain("***8888");

    const bare = sanitizeOwnerBotText("whatsapp 5511999998888");
    expect(bare).not.toContain("5511999998888");
    expect(bare).toContain("***8888");
  });

  it("usa a mesma máscara canônica para telefones com espaços", () => {
    const spaced = sanitizeOwnerBotText("Telefone: 11 99999 8888");
    expect(spaced).not.toContain("99999 8888");
    expect(spaced).toContain("***8888");
    expect(maskOwnerBotPhone("+55 (11) 99999-8888")).toBe("***8888");
  });

  it("mascara e-mail preservando o domínio", () => {
    const result = sanitizeOwnerBotText("contato joao.silva@email.com enviado");
    expect(result).not.toContain("joao.silva@");
    expect(result).toContain("j***@email.com");
  });

  it("não mexe em valores, datas e horários", () => {
    const text = "Faturamento de R$ 1.200,50 em 27/10 às 10:30";
    expect(sanitizeOwnerBotText(text)).toBe(text);
  });

  it("mascara strings profundas do payload de log", () => {
    const payload = {
      raw: "mandar para 11 99999-8888",
      nested: { cliente: { cpf: "123.456.789-01" } },
      count: 3,
    };
    const result = sanitizeOwnerBotValue(payload);
    expect(result.raw).not.toContain("99999-8888");
    expect(result.nested.cliente.cpf).not.toContain("123.456.789-01");
    expect(result.count).toBe(3);
  });

  it("não corta a proteção por profundidade", () => {
    let deep: Record<string, unknown> = { value: "Telefone 11 99999 8888" };
    for (let level = 0; level < 30; level += 1) deep = { deep };

    const result = sanitizeOwnerBotValue(deep);
    let current: unknown = result;
    for (let level = 0; level < 30; level += 1) current = (current as { deep: unknown }).deep;
    expect((current as { value: string }).value).toContain("***8888");
  });

  it("substitui referências circulares sem lançar erro", () => {
    const payload: Record<string, unknown> = { phone: "11 99999 8888" };
    payload.self = payload;

    const result = sanitizeOwnerBotValue(payload) as Record<string, unknown>;
    expect(result.phone).toBe("***8888");
    expect(result.self).toBe("[Circular]");
  });
});
