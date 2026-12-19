import { describe, expect, it } from "vitest";
import {
  isOwnerBotContinuationCancellation,
  parseOwnerBotContinuationValue,
  parseOwnerBotListSelection,
} from "./ownerBotContinuation";

describe("ownerBotContinuation", () => {
  it("cancela por não, cancelar ou parar", () => {
    expect(isOwnerBotContinuationCancellation("não", "FIELD")).toBe(true);
    expect(isOwnerBotContinuationCancellation("cancelar", "FIELD")).toBe(true);
    expect(isOwnerBotContinuationCancellation("parar", "FIELD")).toBe(true);
  });

  it("usa 2 como valor em campo, como seleção em lista e como não na confirmação", () => {
    expect(isOwnerBotContinuationCancellation("2", "FIELD")).toBe(false);
    expect(isOwnerBotContinuationCancellation("2", "SELECT")).toBe(false);
    expect(isOwnerBotContinuationCancellation("2", "CONFIRM")).toBe(true);
  });

  it("interpreta uma escolha numérica", () => {
    const result = parseOwnerBotListSelection("2", [
      { id: "a", label: "A" },
      { id: "b", label: "B" },
    ]);

    expect(result).toMatchObject({ ok: true, index: 2 });
    if (result.ok) expect(result.item.id).toBe("b");
  });

  it("valida os campos mais comuns", () => {
    expect(parseOwnerBotContinuationValue("amount", "R$ 1.200,50")).toEqual({
      ok: true,
      value: 1200.5,
    });
    expect(parseOwnerBotContinuationValue("phone", "11 98765-4321")).toEqual({
      ok: true,
      value: "5511987654321",
    });
    expect(
      parseOwnerBotContinuationValue("date", "28/10", {
        today: "2026-10-27",
      })
    ).toEqual({ ok: true, value: "2026-10-28" });
    expect(parseOwnerBotContinuationValue("time", "17h")).toEqual({
      ok: true,
      value: "17:00",
    });
    expect(parseOwnerBotContinuationValue("clientName", "Maria Silva")).toEqual({
      ok: true,
      value: "Maria Silva",
    });
  });

  it("rejeita valores inválidos sem avançar o fluxo", () => {
    expect(parseOwnerBotContinuationValue("amount", "depois")).toMatchObject({
      ok: false,
    });
    expect(parseOwnerBotContinuationValue("phone", "não tenho")).toMatchObject({
      ok: false,
    });
    expect(parseOwnerBotContinuationValue("subject", "x".repeat(301))).toMatchObject({
      ok: false,
    });
  });
});
