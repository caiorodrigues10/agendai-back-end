import { describe, expect, it } from "vitest";
import {
  phoneVariants,
  parseLeadLines,
  buildOutreachMessage,
  expandSpintax,
  firstName,
  isOptOutText,
  normalizeLeadPhone,
  renderLeadTemplate,
} from "./outreachText";
import {
  isInsideSendWindow,
  nextSendWindowStart,
  randomDelayMs,
  startOfLocalDay,
} from "./outreachConfig";

const cfg = {
  utcOffsetHours: -3,
  sendDays: [1, 2, 3, 4, 5],
  windowStartHour: 9,
  windowEndHour: 18,
  minDelayMs: 60_000,
  maxDelayMs: 180_000,
};

describe("normalizeLeadPhone", () => {
  it("adiciona DDI e aceita máscaras", () => {
    expect(normalizeLeadPhone("(11) 91234-5678")).toBe("5511912345678");
    expect(normalizeLeadPhone("+55 11 91234-5678")).toBe("5511912345678");
    expect(normalizeLeadPhone("011912345678")).toBe("5511912345678");
  });

  it("rejeita números inválidos", () => {
    expect(normalizeLeadPhone("")).toBeNull();
    expect(normalizeLeadPhone("12345")).toBeNull();
    expect(normalizeLeadPhone("+1 415 555 2671")).toBeNull();
    expect(normalizeLeadPhone("(11) 31234-5678")).toBeNull();
    expect(normalizeLeadPhone("(05) 91234-5678")).toBeNull();
  });
});

describe("modelo de mensagem", () => {
  it("usa só o primeiro nome", () => {
    expect(firstName("  maria SILVA ")).toBe("Maria");
    expect(firstName(null)).toBe("");
  });

  it("remove o marcador quando não há nome", () => {
    expect(renderLeadTemplate("Olá {{nome}}, tudo bem?", { name: null })).toBe("Olá, tudo bem?");
    expect(renderLeadTemplate("Olá {{nome}}!", { name: "joão pedro" })).toBe("Olá João!");
  });

  it("expande variações de forma determinística com rng fixo", () => {
    expect(expandSpintax("{oi|olá|e aí}, tudo bem?", () => 0)).toBe("oi, tudo bem?");
    expect(expandSpintax("{oi|olá|e aí}", () => 0.99)).toBe("e aí");
  });

  it("sempre anexa o rodapé de descadastro", () => {
    const text = buildOutreachMessage("Olá {{nome}}!", { name: "Ana" }, "Responda SAIR.", () => 0);
    expect(text).toBe("Olá Ana!\n\nResponda SAIR.");
  });
});

describe("isOptOutText", () => {
  it("reconhece pedidos de descadastro", () => {
    for (const text of ["SAIR", "sair!", "Parar", "não quero", "Não tenho interesse, obrigado", "stop", "Me remova da lista"]) {
      expect(isOptOutText(text), text).toBe(true);
    }
  });

  it("não confunde respostas normais", () => {
    for (const text of ["Tenho interesse!", "Como funciona?", "Quanto custa", "ok", ""]) {
      expect(isOptOutText(text), text).toBe(false);
    }
  });
});

describe("janela de envio", () => {
  // 2026-12-14 é segunda-feira
  it("aceita horário comercial em dia útil e recusa fora dele", () => {
    expect(isInsideSendWindow(new Date("2026-12-14T15:00:00Z"), cfg)).toBe(true); // 12h BRT
    expect(isInsideSendWindow(new Date("2026-12-14T10:00:00Z"), cfg)).toBe(false); // 07h BRT
    expect(isInsideSendWindow(new Date("2026-12-14T22:00:00Z"), cfg)).toBe(false); // 19h BRT
    expect(isInsideSendWindow(new Date("2026-12-13T15:00:00Z"), cfg)).toBe(false); // domingo
  });

  it("calcula a próxima abertura da janela", () => {
    // sexta 19h BRT -> segunda 09h BRT
    expect(nextSendWindowStart(new Date("2026-12-11T22:00:00Z"), cfg).toISOString()).toBe(
      "2026-12-14T12:00:00.000Z"
    );
    // segunda 07h BRT -> segunda 09h BRT
    expect(nextSendWindowStart(new Date("2026-12-14T10:00:00Z"), cfg).toISOString()).toBe(
      "2026-12-14T12:00:00.000Z"
    );
  });

  it("calcula o início do dia local", () => {
    expect(startOfLocalDay(new Date("2026-12-14T15:00:00Z"), cfg).toISOString()).toBe(
      "2026-12-14T03:00:00.000Z"
    );
    expect(startOfLocalDay(new Date("2026-12-14T02:00:00Z"), cfg).toISOString()).toBe(
      "2026-12-13T03:00:00.000Z"
    );
  });

  it("gera atraso dentro do intervalo", () => {
    expect(randomDelayMs(cfg, () => 0)).toBe(60_000);
    expect(randomDelayMs(cfg, () => 0.999999)).toBe(180_000);
  });
});

describe("parseLeadLines", () => {
  it("lê nome e telefone em qualquer ordem", () => {
    expect(parseLeadLines("Maria;11912345678\n(21) 98888-7777, João\n11977776666\n\nlinha sem número")).toEqual([
      { phone: "11912345678", name: "Maria" },
      { phone: "(21) 98888-7777", name: "João" },
      { phone: "11977776666" },
    ]);
  });
});

describe("phoneVariants", () => {
  it("testa o número com e sem o nono dígito", () => {
    expect(phoneVariants("551191234567").sort()).toEqual(["5511991234567", "551191234567"].sort());
    expect(phoneVariants("5511991234567").sort()).toEqual(["5511991234567", "551191234567"].sort());
  });
});
