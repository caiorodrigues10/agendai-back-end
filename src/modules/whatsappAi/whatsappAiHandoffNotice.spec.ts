import { describe, expect, it, vi } from "vitest";

const push = vi.fn(async () => ({}));
vi.mock("@/modules/notifications/services/pushNotificationService", () => ({
  sendPushToBarbershop: push,
}));
vi.mock("@/libs/prismaClient", () => ({ prisma: {} }));
vi.mock("@/modules/whatsappOwnerBot/ownerBotSubscription", () => ({
  hasOwnerBotAccess: async () => false,
}));

describe("aviso de transferência", () => {
  it("não repete o push a cada mensagem do cliente", async () => {
    const { notifyAiHandoff } = await import("./whatsappAiHandoffNotice");
    await notifyAiHandoff("shop", "5511999999999", "conv-repetida");
    await notifyAiHandoff("shop", "5511999999999", "conv-repetida");
    expect(push).toHaveBeenCalledTimes(1);
  });
});
