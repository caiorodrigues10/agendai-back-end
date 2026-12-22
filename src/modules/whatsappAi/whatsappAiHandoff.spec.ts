import { describe, expect, it } from "vitest";
import { detectAiIntent, isAiAcknowledgement, shouldEscalate } from "./whatsappAiIntent";

describe("transferência para humano", () => {
  it.each(["ok", "👍", "👍🏽", "Tá bom!"])("'%s' é só confirmação e não transfere", (text) => {
    expect(isAiAcknowledgement(text)).toBe(true);
    expect(shouldEscalate(detectAiIntent(text))).toBe(false);
  });

  it.each(["?", "vocês aceitam criança?", "sim"])("'%s' recebe o menu, sem transferir", (text) => {
    expect(isAiAcknowledgement(text)).toBe(false);
    expect(shouldEscalate(detectAiIntent(text))).toBe(false);
  });

  it.each(["quero um atendente", "preciso cancelar"])("'%s' transfere", (text) => {
    expect(shouldEscalate(detectAiIntent(text))).toBe(true);
  });
});
