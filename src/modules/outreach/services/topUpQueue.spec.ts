import { beforeEach, describe, expect, it, vi } from "vitest";
import { topUpQueue } from "./topUpQueue";

const db = vi.hoisted(() => ({
  outreachCampaign: { findMany: vi.fn(), update: vi.fn() },
  outreachLead: { findMany: vi.fn() },
  outreachCampaignRecipient: { count: vi.fn(), createMany: vi.fn(), deleteMany: vi.fn() },
  outreachSetting: { findUnique: vi.fn() },
}));
vi.mock("@/libs/prismaClient", () => ({ prisma: db }));

describe("topUpQueue", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    db.outreachCampaign.findMany.mockResolvedValue([{ id: "c1", category: "barbearia" }]);
    db.outreachLead.findMany.mockResolvedValue([{ id: "l1" }]);
    db.outreachCampaignRecipient.deleteMany.mockResolvedValue({ count: 0 });
    db.outreachCampaignRecipient.deleteMany.mockResolvedValue({ count: 0 });
  });

  it("não adiciona enquanto houver envios em aberto", async () => {
    db.outreachCampaignRecipient.count.mockResolvedValue(1);
    await topUpQueue();
    expect(db.outreachCampaignRecipient.createMany).not.toHaveBeenCalled();
  });

  it("com a fila zerada, adiciona um lote de até 5.000", async () => {
    db.outreachCampaignRecipient.count.mockResolvedValue(0);
    await topUpQueue();
    expect(db.outreachLead.findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 5_000 }));
    expect(db.outreachCampaignRecipient.createMany).toHaveBeenCalledOnce();
    // Sem escolha no painel, só entram as certeiras.
    expect(db.outreachLead.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ score: { gte: 3 } }) }));
  });

  it("por padrão, só as certeiras entram na fila", async () => {
    db.outreachCampaignRecipient.count.mockResolvedValue(0);
    await topUpQueue();
    expect(db.outreachLead.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ score: { gte: 3 } }) })
    );
  });
});
