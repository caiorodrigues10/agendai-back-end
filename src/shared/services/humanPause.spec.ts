import { describe, expect, it } from "vitest";
import { handleShopOutgoing, isAiPausedByHuman, recordPlatformSend } from "./humanPause";

const body = (phone: string, text: string, shop: string) => ({
  instance: `shop-${shop}`,
  sender: "5511900000000@s.whatsapp.net",
  data: {
    key: { fromMe: true, remoteJid: `${phone}@s.whatsapp.net`, id: "X" },
    message: { conversation: text },
  },
});

describe("atendimento manual no número do salão", () => {
  it("mensagem digitada pelo salão pausa a IA só com aquele cliente", async () => {
    await expect(handleShopOutgoing(body("5511911111111", "oi, já vejo", "a"))).resolves.toBe(true);
    await expect(isAiPausedByHuman("a", "5511911111111")).resolves.toBe(true);
    await expect(isAiPausedByHuman("a", "5511922222222")).resolves.toBe(false);
  });

  it("eco de envio da plataforma não pausa, mesmo sem o nono dígito", async () => {
    await recordPlatformSend("shop-b", "5511933333333", "Seu horário é amanhã");
    await handleShopOutgoing(body("551133333333", "Seu horário é amanhã", "b"));
    await expect(isAiPausedByHuman("b", "5511933333333")).resolves.toBe(false);
  });

  it("conversa consigo mesmo não pausa", async () => {
    await handleShopOutgoing(body("5511900000000", "agenda", "c"));
    await expect(isAiPausedByHuman("c", "5511900000000")).resolves.toBe(false);
  });

  it("mensagem recebida do cliente segue o fluxo normal", async () => {
    await expect(handleShopOutgoing({ instance: "shop-d", data: { key: { fromMe: false } } })).resolves.toBe(false);
  });
});
