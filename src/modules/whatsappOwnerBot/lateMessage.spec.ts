import { describe, expect, it } from "vitest";
import { lateQuestion, validUntil } from "./lateMessage";

const TZ = "America/Sao_Paulo";
const at = (iso: string) => Date.parse(`${iso}-03:00`);
const day = { isOpen: true, openTime: "09:00", closeTime: "19:00" };

describe("mensagem atrasada", () => {
  it("vale até o fechamento", () => {
    expect(validUntil(at("2026-12-23T14:00:00"), TZ, day)).toBe(at("2026-12-23T19:00:00"));
  });
  it("depois de fechar ou sem expediente, vale até o fim do dia", () => {
    const end = at("2026-12-23T23:59:59.999");
    expect(validUntil(at("2026-12-23T21:00:00"), TZ, day)).toBe(end);
    expect(validUntil(at("2026-12-23T10:00:00"), TZ, null)).toBe(end);
  });
  it("aceita fechamento depois da meia-noite", () => {
    const night = { isOpen: true, openTime: "18:00", closeTime: "02:00" };
    expect(validUntil(at("2026-12-23T23:00:00"), TZ, night)).toBe(at("2026-12-24T02:00:00"));
  });
  it("pergunta citando a mensagem e o horário", () => {
    const question = lateQuestion("cancelar Pedro", at("2026-12-23T14:00:00"), TZ);
    expect(question).toContain('"cancelar Pedro"');
    expect(question).toContain("14:00");
  });
});
