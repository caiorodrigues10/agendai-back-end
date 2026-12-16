import { beforeEach, describe, expect, it, vi } from "vitest";
import { EvolutionWhatsAppAiMessenger } from "./whatsappAiMessenger";
import { sendWhatsAppMessageDetailed } from "@/shared/services/evolutionApiService";
import { enqueueBotReplyRetry } from "@/shared/infra/queue/whatsappQueue";

vi.mock("@/shared/services/evolutionApiService", () => ({
  sendWhatsAppMessageDetailed: vi.fn(),
}));
vi.mock("@/shared/services/platformWhatsAppSettings", () => ({
  getPlatformWhatsAppSettings: async () => ({
    aiGloballyEnabled: true,
    ownerBotGloballyEnabled: true,
    outboundPaused: false,
  }),
}));
vi.mock("@/shared/infra/queue/whatsappQueue", () => ({
  enqueueBotReplyRetry: vi.fn(async () => undefined),
}));

describe("reenvio de respostas do WhatsApp", () => {
  beforeEach(() => vi.clearAllMocks());

  it("enfileira apenas a parte que falhou pela instância original", async () => {
    vi.mocked(sendWhatsAppMessageDetailed)
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: false });
    const firstPart = "a".repeat(1500);
    const messenger = new EvolutionWhatsAppAiMessenger();

    await expect(messenger.send("5511999999999", `${firstPart}\nsegunda parte`, "shop-test"))
      .resolves.toBe(false);

    expect(enqueueBotReplyRetry).toHaveBeenCalledExactlyOnceWith({
      phone: "5511999999999",
      message: "segunda parte",
      instanceName: "shop-test",
      platform: false,
      botReply: "ai",
    });
  });
});
