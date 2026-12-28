import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  email: vi.fn(),
  whatsapp: vi.fn(),
  owner: vi.fn(),
  shops: vi.fn(),
}));
vi.mock("@/libs/prismaClient", () => ({ prisma: { subscription: { findMany: mocks.findMany }, barbershop: { findMany: mocks.shops } } }));
vi.mock("@/shared/infra/queue/emailQueue", () => ({ enqueueEmail: mocks.email }));
vi.mock("@/shared/infra/queue", () => ({ enqueueWhatsApp: mocks.whatsapp }));
vi.mock("@/modules/email/services/ownerContact", () => ({ getOwnerContactForBarbershop: mocks.owner }));

import { runFreeTrialEndingReminders, runTrialEndingReminders } from "./emailReminders.cron";

const subscription = {
  id: "sub-1",
  endDate: new Date(Date.now() + 3 * 86_400_000),
  plan: { name: "Pro", price: 50 },
  barbershop: { id: "s1", whatsapp: "11999998888" },
};

describe("aviso de fim do teste no WhatsApp", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.EVOLUTION_INSTANCE_NAME = "plataforma";
    mocks.findMany.mockResolvedValue([subscription]);
    mocks.owner.mockResolvedValue({ name: "Ana", email: "ana@exemplo.com" });
  });

  it("manda WhatsApp e e-mail", async () => {
    await runTrialEndingReminders();
    expect(mocks.whatsapp).toHaveBeenCalledWith(
      expect.objectContaining({
        phone: "11999998888",
        instanceName: "plataforma",
        deduplicationKey: "trial-ending-wa:sub-1:3",
      })
    );
    expect(mocks.email).toHaveBeenCalledTimes(1);
  });

  it("falha no WhatsApp não segura o e-mail", async () => {
    mocks.whatsapp.mockRejectedValue(new Error("fora do ar"));
    await runTrialEndingReminders();
    expect(mocks.email).toHaveBeenCalledTimes(1);
  });

  it("dono sem e-mail ainda recebe o WhatsApp", async () => {
    mocks.owner.mockResolvedValue(null);
    await runTrialEndingReminders();
    expect(mocks.whatsapp).toHaveBeenCalledTimes(1);
  });

  it("avisa o teste sem plano escolhido", async () => {
    mocks.shops.mockResolvedValue([{ id: "s2", whatsapp: "11988887777", adminPlanGrant: null }]);
    await runFreeTrialEndingReminders();
    expect(mocks.whatsapp).toHaveBeenCalledWith(
      expect.objectContaining({ phone: "11988887777", deduplicationKey: "trial-ending-wa:s2:3" })
    );
  });

  it("não avisa quem tem plano liberado pelo admin", async () => {
    mocks.shops.mockResolvedValue([{ id: "s3", whatsapp: "11977776666", adminPlanGrant: { revokedAt: null } }]);
    await runFreeTrialEndingReminders();
    expect(mocks.whatsapp).not.toHaveBeenCalled();
  });
});
