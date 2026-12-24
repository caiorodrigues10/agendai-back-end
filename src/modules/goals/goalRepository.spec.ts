import { describe, expect, it, vi } from "vitest";
import { GoalRepository } from "./goalRepository";

const db = vi.hoisted(() => ({
  professionalGoal: {
    findUnique: vi.fn(),
  },
  queueItem: { aggregate: vi.fn() },
  appointment: { aggregate: vi.fn() },
  barbershop: { findUnique: vi.fn() },
}));
vi.mock("@/libs/prismaClient", () => ({ prisma: db }));

describe("progresso de meta de faturamento", () => {
  it("soma fila e agenda, com o último dia inteiro no fuso do salão", async () => {
    db.professionalGoal.findUnique.mockResolvedValue({
      id: "goal-1",
      barbershopId: "shop-1",
      professionalId: "staff-1",
      metric: "REVENUE",
      target: 1000,
      startDate: new Date("2026-12-01T00:00:00Z"),
      endDate: new Date("2026-12-31T00:00:00Z"),
    });
    db.barbershop.findUnique.mockResolvedValue({ timezone: "America/Sao_Paulo" });
    db.queueItem.aggregate.mockResolvedValue({ _sum: { finalPrice: 100 } });
    db.appointment.aggregate.mockResolvedValue({ _sum: { finalPrice: 300 } });

    const progress = await new GoalRepository().getProgress("goal-1", "shop-1");

    expect(progress).toMatchObject({ current: 400, percentage: 40 });
    const { where } = db.appointment.aggregate.mock.calls[0][0];
    expect(where.completedAt.gte.toISOString()).toBe("2026-12-01T03:00:00.000Z");
    expect(where.completedAt.lte.toISOString()).toBe("2027-01-01T02:59:59.999Z");
    // Quem passou pela fila já foi somado lá.
    expect(where.queueItems).toEqual({ none: { status: "COMPLETED" } });
  });
});
