import { expect, it, vi } from "vitest";

const reasons: Record<string, string> = {
  horario: "fora da janela de envio",
  cota: "cota diária atingida",
  categoria: "limite diário da categoria atingido",
  intervalo: "próximo envio",
  ocupado: "número ocupado com outro envio",
};
const queue = vi.hoisted(() => ({ enqueueOutreachCampaign: vi.fn(), promoteOutreachCampaignJob: vi.fn() }));
vi.mock("@/shared/infra/queue/outreachQueue", () => queue);
vi.mock("@/shared/infra/queue/redisConnection", () => ({
  getRedisConnection: () => ({ get: async (key: string) => JSON.stringify({ reason: reasons[key.split(":")[2]] }) }),
}));
vi.mock("@/libs/prismaClient", () => ({
  prisma: { outreachCampaign: { findMany: async () => Object.keys(reasons).map((id) => ({ id })) } },
}));

import { wakeBlockedCampaigns } from "./wakeCampaigns";

it("reavalia quem espera por horário, limite ou intervalo", async () => {
  await wakeBlockedCampaigns();
  expect(queue.promoteOutreachCampaignJob.mock.calls.map(([id]) => id).sort()).toEqual(["categoria", "cota", "horario", "intervalo"]);
});
