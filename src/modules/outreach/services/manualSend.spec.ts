import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  outreachLead: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
  outreachCampaignRecipient: { updateMany: vi.fn() },
}));
const whatsapp = vi.hoisted(() => ({
  isOutboundPaused: vi.fn().mockResolvedValue(false),
  getInstanceStatus: vi.fn().mockResolvedValue({ state: "open" }),
  checkNumbers: vi.fn().mockResolvedValue(null),
  sendMessage: vi.fn().mockResolvedValue({ ok: true, providerId: "m1" }),
}));
vi.mock("@/libs/prismaClient", () => ({ prisma: db }));
vi.mock("tsyringe", () => ({ container: { resolve: () => whatsapp } }));
vi.mock("@/shared/infra/queue/redisConnection", () => ({
  getRedisConnection: () => ({ set: async () => "OK", incr: async () => 1, expire: async () => 1, del: async () => 1, decr: async () => 0 }),
}));

import { sendManual } from "./manualSend";

const input = { category: "cat-spa", phone: "11912345678", message: "Olá {{nome}}! Conheça o sistema." };

describe("envio manual", () => {
  beforeEach(() => vi.clearAllMocks());

  it("envia sem nome e salva o contato para as respostas funcionarem", async () => {
    db.outreachLead.findFirst.mockResolvedValue(null);
    expect(await sendManual(input)).toEqual({ providerId: "m1" });
    expect(whatsapp.sendMessage).toHaveBeenCalledWith(expect.objectContaining({ text: "Olá! Conheça o sistema.", category: "cat-spa" }));
    expect(db.outreachLead.create).toHaveBeenCalledWith({ data: expect.objectContaining({ phone: "5511912345678", status: "SENT" }) });
  });

  it("nunca envia para quem pediu para sair", async () => {
    db.outreachLead.findFirst.mockResolvedValue({ status: "OPTED_OUT" });
    await expect(sendManual({ ...input, force: true })).rejects.toThrow("pediu para não receber");
    expect(whatsapp.sendMessage).not.toHaveBeenCalled();
  });
});
