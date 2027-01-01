import { beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => new Map<string, string>());
const findMany = vi.hoisted(() => vi.fn());
const execute = vi.hoisted(() => vi.fn());
const state = vi.hoisted(() => ({ value: "open" }));
vi.mock("@/libs/prismaClient", () => ({ prisma: { outreachCampaign: { findMany } } }));
vi.mock("@/shared/infra/queue/redisConnection", () => ({
  getRedisConnection: () => ({
    set: async (k: string, v: string) => { if (!store.has(k)) store.set(k, v); },
    get: async (k: string) => store.get(k) ?? null,
    del: async (k: string) => { store.delete(k); },
  }),
}));
vi.mock("../useCases/ResumeCampaignUseCase", () => ({ ResumeCampaignUseCase: class {} }));
vi.mock("tsyringe", () => ({
  container: { resolve: (t: unknown) => (typeof t === "string" ? { getInstanceStatus: async () => ({ state: state.value }) } : { execute }) },
}));

import { autoResumeCampaigns, RESUME_AFTER_MS } from "./autoResume";

const paused = (pauseReason: string) => [{ id: "c1", category: "global", status: "PAUSED", pauseReason }];

describe("retomada automática", () => {
  beforeEach(() => { store.clear(); execute.mockClear(); state.value = "open"; });

  it("volta depois de 15 min, e de novo em cada pausa", async () => {
    findMany.mockResolvedValue(paused("5 falhas seguidas"));
    for (const start of [0, 10 * RESUME_AFTER_MS, 20 * RESUME_AFTER_MS]) {
      await autoResumeCampaigns(start);
      await autoResumeCampaigns(start + RESUME_AFTER_MS - 1);
      expect(execute).not.toHaveBeenCalled();
      await autoResumeCampaigns(start + RESUME_AFTER_MS);
      expect(execute).toHaveBeenCalledWith("c1");
      execute.mockClear();
    }
  });

  it("não mexe em pausa manual", async () => {
    findMany.mockResolvedValue(paused("Pausada manualmente"));
    await autoResumeCampaigns(0);
    await autoResumeCampaigns(RESUME_AFTER_MS);
    expect(execute).not.toHaveBeenCalled();
  });

  it("espera o WhatsApp conectar", async () => {
    findMany.mockResolvedValue(paused("sem confirmação de entrega"));
    state.value = "close";
    await autoResumeCampaigns(0);
    await autoResumeCampaigns(RESUME_AFTER_MS);
    expect(execute).not.toHaveBeenCalled();
  });
});
