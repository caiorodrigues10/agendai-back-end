import { describe, expect, it } from "vitest";
import { AppError } from "@/shared/errors/AppError";
import { toSafeOwnerBotError } from "./ownerBotErrors";

describe("toSafeOwnerBotError", () => {
  it.each([
    "SUBSCRIPTION_REQUIRED",
    "CPF_BLOCKED",
    "DASHBOARD_REQUIRED",
    "PRODUCTS_INVENTORY_REQUIRED",
  ])("usa a mensagem curta para %s", (code) => {
    const error = new AppError(
      JSON.stringify({ code, message: "detalhe interno que não deve escapar" }),
      403
    );

    const safe = toSafeOwnerBotError(error);

    expect(safe.code).toBe(code);
    expect(safe.message).not.toContain("detalhe interno");
    expect(safe.message.length).toBeLessThanOrEqual(180);
  });

  it("não revela detalhes de erro desconhecido", () => {
    const safe = toSafeOwnerBotError(new Error("SELECT * FROM users WHERE cpf = '12345678909'"));

    expect(safe.message).toBe("Não consegui concluir agora. Tente novamente.");
    expect(safe.message).not.toContain("SELECT");
    expect(safe.message).not.toContain("12345678909");
  });

  it("não revela detalhes internos de AppError 5xx", () => {
    const safe = toSafeOwnerBotError(
      new AppError("connection string postgres://user:secret@db/app", 500)
    );

    expect(safe.message).toBe("Não consegui concluir agora. Tente novamente.");
    expect(safe.message).not.toContain("postgres");
  });

  it("não expõe uma regra de negócio 4xx fora da allowlist", () => {
    const safe = toSafeOwnerBotError(new AppError("Fiado não encontrado para 11988887777", 404));

    expect(safe.message).toBe("Não consegui concluir esta ação.");
    expect(safe.message).not.toContain("Fiado");
    expect(safe.message).not.toContain("11988887777");
    expect(safe.statusCode).toBe(404);
  });
});
