import { describe, expect, it, vi } from "vitest";
import { handOffToClientAssistant, UNAVAILABLE_REPLY } from "./clientHandoff";

const message = {
  messageId: "m1",
  phone: "5511988887777",
  text: "Agendar",
  instanceName: "platform",
};

describe("cliente no número da plataforma", () => {
  it("segue para o atendente de clientes", async () => {
    const handleIncoming = vi.fn(async () => ({ status: "clarify_shop" as const, options: [] }));
    const handled = await handOffToClientAssistant(message, {
      isClient: async () => true,
      assistant: { handleIncoming },
    });
    expect(handled).toBe(true);
    expect(handleIncoming).toHaveBeenCalledWith({ ...message, platformLine: true });
  });

  it("número que não é cliente continua com o robô do dono", async () => {
    const handleIncoming = vi.fn();
    const handled = await handOffToClientAssistant(message, {
      isClient: async () => false,
      assistant: { handleIncoming },
    });
    expect(handled).toBe(false);
    expect(handleIncoming).not.toHaveBeenCalled();
  });

  it("avisa o cliente quando o salão está sem atendente", async () => {
    const send = vi.fn(async () => true);
    await handOffToClientAssistant(message, {
      isClient: async () => true,
      assistant: {
        handleIncoming: async () => ({
          status: "ignored",
          reason: "atendente de IA desativado no salão",
        }),
      },
      send,
    });
    expect(send).toHaveBeenCalledWith(message.phone, UNAVAILABLE_REPLY, "platform");
  });
});
