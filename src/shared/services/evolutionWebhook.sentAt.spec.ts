import { describe, expect, it } from "vitest";
import { parseEvolutionWebhook } from "./evolutionWebhook";

const parse = (messageTimestamp?: unknown) =>
  parseEvolutionWebhook({
    data: {
      key: { id: "m1", remoteJid: "5511999999999@s.whatsapp.net" },
      message: { conversation: "agenda" },
      messageTimestamp,
    },
  }) as { sentAt?: number };

describe("horário de envio", () => {
  it("converte segundos em milissegundos", () => {
    expect(parse(1_700_000_000).sentAt).toBe(1_700_000_000_000);
    expect(parse("1700000000").sentAt).toBe(1_700_000_000_000);
    expect(parse({ low: 1_700_000_000 }).sentAt).toBe(1_700_000_000_000);
  });
  it("não usa horário ausente nem futuro", () => {
    expect(parse().sentAt).toBeUndefined();
    expect(parse(99_999_999_999).sentAt).toBeLessThanOrEqual(Date.now());
  });
});
