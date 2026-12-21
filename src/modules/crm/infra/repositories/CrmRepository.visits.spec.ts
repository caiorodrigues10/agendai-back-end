import { expect, it, vi } from "vitest";
import { CrmRepository } from "./CrmRepository";

const findFirst = vi.hoisted(() => vi.fn());
vi.mock("@/libs/prismaClient", () => ({ prisma: { salonClient: { findFirst } } }));

it("conta agenda e fila sem duplicar a visita e considera apenas saldo em aberto", async () => {
  const visit = { service: { name: "Barba" }, completedAt: new Date(), status: "COMPLETED" };
  findFirst.mockResolvedValue({
    id: "c", packages: [], retailSales: [], financialEvents: [],
    queueItems: [{ ...visit, appointmentId: "a" }],
    appointments: [{ ...visit, id: "a" }, { ...visit, id: "b" }, { ...visit, id: "d", status: "CANCELLED" }],
    fiados: [
      { status: "PARTIAL", originalAmount: 50, paidAmount: 10, creditAdjustedAmount: 5 },
      { status: "FORGIVEN", originalAmount: 100, paidAmount: 0 },
    ],
  });
  expect(await new CrmRepository().getClientProfile("shop", "c")).toMatchObject({
    visits: 2, favoriteService: "Barba", outstanding: 35, lastVisitAt: visit.completedAt.toISOString(),
  });
});
