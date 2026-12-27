import "reflect-metadata";
import { describe, expect, it, vi } from "vitest";

vi.mock("../services/outreachNumbers", async (original) => ({
  ...(await original<typeof import("../services/outreachNumbers")>()),
  hasOwnNumber: async () => true,
  sendScope: async (category: string) => ({ category }),
}));
vi.mock("../services/outreachSettings", () => ({
  getActiveCategory: async () => "global",
  getOutreachSettings: async () => ({ firstMessage: "" }),
}));

import { ProcessOutreachTickUseCase } from "./ProcessOutreachTickUseCase";

const NOON = new Date("2026-12-14T15:00:00Z");

function setup(outcome: unknown = { ok: true, providerId: "m1" }) {
  process.env.EVOLUTION_OUTREACH_INSTANCE_NAME = "divulgacao";
  const campaigns = {
    findById: async (id: string) => ({ id, status: "RUNNING", category: id, message: "Olá" }),
    countSentSince: async () => 0,
    findNextPendingRecipient: async (id: string) => ({ id: `r-${id}`, lead: { id: "l", phone: "5511999999999", status: "NEW", name: null, lastContactedAt: null } }),
    claimRecipient: async () => true,
    markRecipientSent: vi.fn(async () => undefined),
    markRecipientFailed: vi.fn(async () => undefined),
    releaseRecipient: vi.fn(async () => undefined),
    refreshCounts: async () => undefined,
    findRecentAttemptStatuses: async () => [],
  };
  const sendMessage = vi.fn(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    return outcome;
  });
  const provider = {
    isOutboundPaused: async () => false,
    getInstanceStatus: async () => ({ state: "open" }),
    acquireSendSlot: async () => 0,
    releaseSendSlot: async () => undefined,
    checkNumbers: async (phones: string[]) => new Map(phones.map((p) => [p, true])),
    sendMessage,
  };
  return { campaigns, sendMessage, tick: new ProcessOutreachTickUseCase(campaigns as never, provider as never) };
}

describe("resistência a falhas", () => {
  it("20 números enviam juntos e o mesmo número não envia em dobro", async () => {
    const { tick, sendMessage } = setup();
    const ids = Array.from({ length: 20 }, (_, i) => `cat-n${i}`);
    await Promise.all([...ids, ...ids].map((id) => tick.execute(id, NOON)));
    expect(sendMessage).toHaveBeenCalledTimes(20);
  });

  it("envio aceito sem confirmação não volta para a fila", async () => {
    const { tick, campaigns } = setup({ ok: false, errorCode: "EVOLUTION_UNCONFIRMED", error: "sem id" });
    await tick.execute("cat-a", NOON);
    expect(campaigns.releaseRecipient).not.toHaveBeenCalled();
    expect(campaigns.markRecipientFailed).toHaveBeenCalledWith("r-cat-a", "SEM_CONFIRMACAO: sem id", undefined);
  });

  it("insiste em gravar quando o banco oscila depois do envio", async () => {
    const { tick, campaigns } = setup();
    campaigns.markRecipientSent.mockRejectedValueOnce(new Error("banco fora"));
    await tick.execute("cat-b", NOON);
    expect(campaigns.markRecipientSent).toHaveBeenCalledTimes(2);
  });
});
