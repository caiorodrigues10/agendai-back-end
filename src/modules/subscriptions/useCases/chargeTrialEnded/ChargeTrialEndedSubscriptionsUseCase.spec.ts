/// <reference types="vitest/globals" />
import { ChargeTrialEndedSubscriptionsUseCase } from "./ChargeTrialEndedSubscriptionsUseCase";

const prismaMock = vi.hoisted(() => ({
  subscription: { findMany: vi.fn(), update: vi.fn() },
  invoice: { findFirst: vi.fn(), create: vi.fn() },
}));

vi.mock("@/libs/prismaClient", () => ({ prisma: prismaMock }));
vi.mock("@/modules/subscriptions/services/handleSubscriptionPaymentWebhook", () => ({
  handleSubscriptionPaymentWebhook: vi.fn(),
}));
vi.mock("@/shared/infra/http/middlewares/subscriptionAccessCache", () => ({
  invalidateSubscriptionCache: vi.fn(),
}));
vi.mock("@/shared/utils/encryption", () => ({ decrypt: vi.fn() }));
vi.mock("@/shared/infra/queue/emailQueue", () => ({ enqueueEmail: vi.fn() }));
vi.mock("@/modules/email/services/ownerContact", () => ({
  getOwnerContactForBarbershop: vi.fn(),
}));
vi.mock("@/shared/utils/logger", () => ({
  getModuleLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() }),
}));

describe("ChargeTrialEndedSubscriptionsUseCase admin plan grants", () => {
  afterEach(() => vi.clearAllMocks());

  it("skips card charges while a plan grant is active", async () => {
    prismaMock.subscription.findMany.mockResolvedValue([
      {
        id: "sub-1",
        barbershopId: "shop-1",
        plan: { name: "Pro", price: 199 },
        barbershop: {
          id: "shop-1",
          name: "Barbearia Teste",
          createdAt: new Date("2026-01-01T00:00:00.000Z"),
          adminPlanGrant: { revokedAt: null },
        },
      },
    ]);

    const asaasService = { createPayment: vi.fn(), mapStatusToLocal: vi.fn() };
    const useCase = new ChargeTrialEndedSubscriptionsUseCase(
      asaasService as never,
      {} as never,
    );

    const result = await useCase.execute(new Date("2026-12-01T00:00:00.000Z"));

    expect(result).toMatchObject({ scanned: 1, skipped: 1, charged: 0, failed: 0 });
    expect(prismaMock.invoice.create).not.toHaveBeenCalled();
    expect(asaasService.createPayment).not.toHaveBeenCalled();
  });
});
