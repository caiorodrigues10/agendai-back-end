import { describe, expect, it, vi } from "vitest";
import { prisma } from "@/libs/prismaClient";
import { GetAppointmentReportUseCase } from "./GetAppointmentReportUseCase";

vi.mock("@/libs/prismaClient", () => ({
  prisma: {
    barbershop: { findUnique: vi.fn() },
    appointment: { findMany: vi.fn() },
    dailyWeatherLog: { findMany: vi.fn() },
  },
}));
vi.mock("@/modules/financial/ledger/shopTime", () => ({
  shopToday: () => "2026-12-02",
  shopDateKey: () => "2026-11-29",
}));

describe("GetAppointmentReportUseCase", () => {
  it("mantém a agenda completa e separa chuva, sol e falta de registro", async () => {
    const shopId = "shop-qa";
    const date = (day: string) => new Date(day);
    vi.mocked(prisma.barbershop.findUnique).mockResolvedValue({
      businessSegment: "BARBERSHOP", timezone: "America/Sao_Paulo", createdAt: date("2026-11-29"),
    } as never);
    vi.mocked(prisma.appointment.findMany).mockResolvedValue([
      {
        id: "appointment-qa", date: date("2026-12-01"), time: "15:30",
        customerName: "Cliente QA", status: "COMPLETED", service: { id: "corte", name: "Corte" },
      },
    ] as never);
    vi.mocked(prisma.dailyWeatherLog.findMany).mockResolvedValue([
      { date: date("2026-12-01"), weatherCode: 61, precipitationMm: 12 },
      { date: date("2026-11-30"), weatherCode: 0, precipitationMm: 0 },
      { date: date("2026-11-29"), weatherCode: null, precipitationMm: null },
    ] as never);

    const result = await new GetAppointmentReportUseCase().execute(shopId, 7);

    expect(result.days.map(day => [day.date, day.condition, day.appointments.length])).toEqual([
      ["2026-12-02", "unknown", 0],
      ["2026-12-01", "rain", 1],
      ["2026-11-30", "sun", 0],
      ["2026-11-29", "unknown", 0],
    ]);
    expect(result.days[1]?.appointments[0]).toMatchObject({
      customerName: "Cliente QA", status: "COMPLETED",
    });
    expect(prisma.dailyWeatherLog.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { barbershopId: shopId, date: { gte: date("2026-11-26"), lt: date("2026-12-02") } },
    }));
  });
});
