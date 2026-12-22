import { describe, expect, it, vi } from "vitest";

vi.mock("@/libs/prismaClient", () => ({ prisma: {} }));

describe("regras dos alertas do dono", () => {
  it("só avisa horários que começam nas próximas 2 horas", async () => {
    const { slotsInNextTwoHours } = await import("./ownerAlerts");
    const slots = ["09:00", "10:30", "12:00", "12:30", "10:30"].map((time) => ({ time }));
    expect(slotsInNextTwoHours(slots, "10:00")).toEqual(["10:30", "12:00"]);
  });

  it("meta em risco só depois da metade do prazo e bem atrás do ritmo", async () => {
    const { isGoalAtRisk } = await import("./ownerAlerts");
    const start = new Date("2026-12-01T00:00:00Z");
    const end = new Date("2026-12-30T00:00:00Z");
    expect(isGoalAtRisk(10, start, end, "2026-12-05")).toBe(false);
    expect(isGoalAtRisk(20, start, end, "2026-12-20")).toBe(true);
    expect(isGoalAtRisk(60, start, end, "2026-12-20")).toBe(false);
  });
});
