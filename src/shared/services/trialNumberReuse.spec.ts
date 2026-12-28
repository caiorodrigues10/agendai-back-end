import { beforeEach, describe, expect, it, vi } from "vitest";

const findUnique = vi.fn();
const findMany = vi.fn();
vi.mock("@/libs/prismaClient", () => ({
  prisma: { barbershop: { findUnique: () => findUnique(), findMany: () => findMany() } },
}));

import { evaluateBarbershopAccess } from "./barbershopAccessPolicy";

const day = 86_400_000;
const shop = (ageDays: number, whatsapp: string, status?: string) => ({
  id: "s",
  active: true,
  whatsapp,
  createdAt: new Date(Date.now() - ageDays * day),
  adminPlanGrant: null,
  subscriptions: status ? [{ status, endDate: new Date(Date.now() + 30 * day), asaasCreditCardToken: null }] : [],
});
const allowed = async () => (await evaluateBarbershopAccess({ barbershopId: "s" })).allowed;

describe("teste grátis repetido no mesmo WhatsApp", () => {
  beforeEach(() => {
    findUnique.mockReset();
    findMany.mockReset();
  });

  it("bloqueia a conta nova se o número já venceu em outra, mesmo escrito diferente", async () => {
    findUnique.mockResolvedValue(shop(1, "11999998888"));
    findMany.mockResolvedValue([shop(90, "(11) 9999-8888")]);
    await expect(allowed()).resolves.toBe(false);
  });

  it("libera quando a conta nova assina", async () => {
    findUnique.mockResolvedValue(shop(1, "11999998888", "ACTIVE"));
    findMany.mockResolvedValue([shop(90, "11999998888")]);
    await expect(allowed()).resolves.toBe(true);
  });

  it("libera quando a conta antiga foi renovada", async () => {
    findUnique.mockResolvedValue(shop(1, "11999998888"));
    findMany.mockResolvedValue([shop(90, "11999998888", "ACTIVE")]);
    await expect(allowed()).resolves.toBe(true);
  });

  it("não confunde números diferentes com o mesmo final", async () => {
    findUnique.mockResolvedValue(shop(1, "11999998888"));
    findMany.mockResolvedValue([shop(90, "21999998888")]);
    await expect(allowed()).resolves.toBe(true);
  });
});
