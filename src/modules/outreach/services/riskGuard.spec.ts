import { describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  outreachCampaign: { updateMany: vi.fn() },
  outreachCampaignRecipient: { findMany: vi.fn(async () => [{ campaignId: "c1" }]), updateMany: vi.fn(async () => ({ count: 1 })) },
}));
const sends = vi.hoisted(() => vi.fn());
const refreshCounts = vi.hoisted(() => vi.fn());
const store = vi.hoisted(() => new Map<string, string>());
vi.mock("@/libs/prismaClient", () => ({ prisma: db }));
vi.mock("./recentSends", () => ({ recentSends: sends }));
vi.mock("tsyringe", async (original) => ({
  ...(await original<typeof import("tsyringe")>()),
  container: { resolve: () => ({ refreshCounts }) },
}));
vi.mock("@/shared/infra/queue/redisConnection", () => ({
  getRedisConnection: () => ({
    get: async (k: string) => store.get(k) ?? null,
    set: async (k: string, v: string, ...args: unknown[]) => (args.includes("NX") && store.has(k) ? null : (store.set(k, v), "OK")),
    del: async (k: string) => void store.delete(k),
  }),
}));

import { guardDeliveryRisk } from "./riskGuard";
import { releaseStuckSends } from "./stuckSends";

const list = (total: number, delivered: number) => Array.from({ length: total }, (_, i) => ({ delivered: i < delivered }));

describe("freio de segurança", () => {
  it("pausa uma vez quando quase nada chega", async () => {
    sends.mockResolvedValue(list(10, 9));
    await guardDeliveryRisk();
    expect(db.outreachCampaign.updateMany).not.toHaveBeenCalled();
    sends.mockResolvedValue(list(10, 2));
    await guardDeliveryRisk();
    await guardDeliveryRisk();
    expect(db.outreachCampaign.updateMany).toHaveBeenCalledTimes(1);
  });

  it("tira do limbo o envio interrompido, sem reenviar", async () => {
    expect(await releaseStuckSends()).toBe(1);
    expect(db.outreachCampaignRecipient.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "FAILED" }) })
    );
    expect(refreshCounts).toHaveBeenCalledWith("c1");
  });
});
