import { applyConfirmation } from "./deliveryStatus";

const db = vi.hoisted(() => ({
  outreachCampaignRecipient: { findFirst: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
  outreachLead: { updateMany: vi.fn() },
  $transaction: vi.fn(),
}));
vi.mock("@/libs/prismaClient", () => ({ prisma: db }));

describe("applyConfirmation", () => {
  beforeEach(() => vi.clearAllMocks());

  it("recupera o envio confirmado com atraso", async () => {
    db.outreachCampaignRecipient.findFirst.mockResolvedValue({ id: "r", campaignId: "c", leadId: "l", attemptedAt: null });
    expect(await applyConfirmation("p", "DELIVERY_ACK")).toBe("c");
    expect(db.outreachCampaignRecipient.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "SENT", error: null }) })
    );
    expect(db.outreachCampaignRecipient.updateMany).toHaveBeenCalled();
  });

  it("ignora status que não confirma nada", async () => {
    expect(await applyConfirmation("p", "PENDING")).toBeNull();
    expect(db.outreachCampaignRecipient.findFirst).not.toHaveBeenCalled();
  });
});
