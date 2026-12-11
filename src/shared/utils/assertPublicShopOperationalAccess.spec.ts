/// <reference types="vitest/globals" />
import { prisma } from "@/libs/prismaClient";
import { assertPublicShopOperationalAccess } from "./assertPublicShopOperationalAccess";

vi.mock("@/libs/prismaClient", () => ({
  prisma: { barbershop: { findUnique: vi.fn() } },
}));

const findUnique = vi.mocked(prisma.barbershop.findUnique);
const oldShop = {
  id: "shop-1",
  active: true,
  createdAt: new Date("2025-01-01T12:00:00Z"),
  subscriptions: [],
  adminPlanGrant: null,
};

beforeEach(() => findUnique.mockReset());

it("libera agendamento público com concessão ativa do admin", async () => {
  findUnique.mockResolvedValue({ ...oldShop, adminPlanGrant: { revokedAt: null } } as never);
  await expect(assertPublicShopOperationalAccess("shop-1")).resolves.toBeUndefined();
});

it("recusa concessão revogada quando não há assinatura válida", async () => {
  findUnique.mockResolvedValue({ ...oldShop, adminPlanGrant: { revokedAt: new Date() } } as never);
  await expect(assertPublicShopOperationalAccess("shop-1")).rejects.toMatchObject({
    statusCode: 403,
    message: "Estabelecimento temporariamente indisponível",
  });
});

it("recusa assinatura ativa com período já encerrado", async () => {
  findUnique.mockResolvedValue({
    ...oldShop,
    subscriptions: [{ status: "ACTIVE", endDate: new Date("2025-02-01T12:00:00Z") }],
  } as never);
  await expect(assertPublicShopOperationalAccess("shop-1")).rejects.toMatchObject({ statusCode: 403 });
});
