import { describe, expect, it, vi } from "vitest";
import { getShopOpenState } from "./getShopOpenState";
import { prisma } from "@/libs/prismaClient";

vi.mock("@/libs/prismaClient", () => ({
  prisma: { barbershop: { findUnique: vi.fn() }, schedule: { findMany: vi.fn() } },
}));

describe("Abertura com contexto já carregado", () => {
  it("reutiliza salão e expediente inclusive a madrugada do dia anterior", async () => {
    const state = await getShopOpenState(
      "shop",
      { dateYmd: "2027-03-05", forDateOnly: true },
      {
        shop: {
          timezone: "America/Sao_Paulo",
          manualStatus: "AUTO",
          manualStatusSetAt: null,
          openingMode: "SCHEDULE",
          queueClosedAt: null,
        },
        schedules: [
          { dayOfWeek: 4, isOpen: true, openTime: "20:00", closeTime: "01:00" },
          { dayOfWeek: 5, isOpen: false, openTime: "09:00", closeTime: "18:00" },
        ],
      }
    );
    expect(state.open).toBe(true);
    expect(prisma.barbershop.findUnique).not.toHaveBeenCalled();
    expect(prisma.schedule.findMany).not.toHaveBeenCalled();
  });
});
