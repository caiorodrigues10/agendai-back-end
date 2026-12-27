import { expect, it, vi } from "vitest";
import { listOutreachCategories } from "./outreachSettings";

vi.mock("@/libs/prismaClient", () => ({
  prisma: {
    outreachSetting: { findUnique: async () => ({ data: { id: "cat-petshop" } }), findMany: async () => [] },
    $queryRaw: async () => [],
    outreachLead: { groupBy: async () => [{ category: "global", _count: { _all: 19 } }] },
    outreachCampaign: { findMany: async () => [{ category: "global", status: "RUNNING" }] },
  },
}));

it("preserva a categoria ativa mesmo sem personalização, contatos ou campanhas próprias", async () => {
  vi.stubEnv("VITEST", "");
  try {
    const categories = await listOutreachCategories();
    expect(categories.filter((c) => c.active)).toMatchObject([{ id: "cat-petshop", newCount: 0, running: false }]);
    expect(categories.find((c) => c.id === "global")).toMatchObject({ active: false, newCount: 19, running: true });
  } finally {
    vi.unstubAllEnvs();
  }
});
