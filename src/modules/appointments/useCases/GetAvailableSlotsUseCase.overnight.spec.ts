/// <reference types="vitest/globals" />
import "reflect-metadata";
import { prisma } from "@/libs/prismaClient";
import { GetAvailableSlotsUseCase } from "./appointmentUseCases";

vi.mock("@/libs/prismaClient", () => ({
  prisma: {
    service: { findFirst: vi.fn() },
    user: { findMany: vi.fn() },
    barbershop: { findUnique: vi.fn() },
    appointment: { findMany: vi.fn() },
    calendarBlock: { findMany: vi.fn() },
    appointmentPolicy: { findUnique: vi.fn() },
    schedule: { findMany: vi.fn() },
  },
}));

vi.mock("@/shared/utils/assertOperationEnabled", () => ({
  assertOperationEnabled: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/modules/barbershops/utils/getShopOpenState", () => ({
  getShopOpenState: vi
    .fn()
    .mockResolvedValue({ open: true, reason: "SCHEDULE", queueClosed: false }),
  utcDateFromYmd: (ymd: string) => new Date(`${ymd}T00:00:00.000Z`),
}));

// 2027-03-04 = quinta-feira (4); 2027-03-05 = sexta-feira (5)
const THURSDAY = "2027-03-04";
const FRIDAY = "2027-03-05";

const weekly = [
  { dayOfWeek: 4, isOpen: true, openTime: "20:00", closeTime: "01:00" }, // quinta passa da meia-noite
  { dayOfWeek: 5, isOpen: true, openTime: "09:00", closeTime: "10:00" },
];

describe("GetAvailableSlotsUseCase — expediente que passa da meia-noite", () => {
  beforeEach(() => {
    vi.mocked(prisma.service.findFirst).mockResolvedValue({
      avgTimeMinutes: 30,
      publicBookable: true,
    } as never);
    vi.mocked(prisma.user.findMany).mockResolvedValue([{ id: "staff-1" }] as never);
    vi.mocked(prisma.barbershop.findUnique).mockResolvedValue({
      timezone: "America/Sao_Paulo",
    } as never);
    vi.mocked(prisma.appointment.findMany).mockResolvedValue([] as never);
    vi.mocked(prisma.calendarBlock.findMany).mockResolvedValue([] as never);
    vi.mocked(prisma.appointmentPolicy.findUnique).mockResolvedValue({
      bookingNoticeMinutes: 0,
    } as never);
    vi.mocked(prisma.schedule.findMany).mockResolvedValue(weekly as never);
  });

  it("quinta: do início do expediente até 23:30", async () => {
    const slots = await new GetAvailableSlotsUseCase().execute("shop-1", "svc-1", THURSDAY);
    expect(slots.map((slot: { time: string }) => slot.time)).toEqual([
      "20:00",
      "20:30",
      "21:00",
      "21:30",
      "22:00",
      "22:30",
      "23:00",
      "23:30",
    ]);
    expect(prisma.barbershop.findUnique).toHaveBeenCalledTimes(1);
    expect(prisma.schedule.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.appointmentPolicy.findUnique).toHaveBeenCalledOnce();
  });

  it("sexta: madrugada herdada de quinta (00:00 e 00:30) + expediente de sexta", async () => {
    const slots = await new GetAvailableSlotsUseCase().execute("shop-1", "svc-1", FRIDAY);
    expect(slots.map((slot: { time: string }) => slot.time)).toEqual([
      "00:00",
      "00:30",
      "09:00",
      "09:30",
    ]);
  });

  it("sábado fechado, mas sem madrugada herdada, devolve vazio", async () => {
    vi.mocked(prisma.schedule.findMany).mockResolvedValue([
      { dayOfWeek: 5, isOpen: true, openTime: "09:00", closeTime: "18:00" },
      { dayOfWeek: 6, isOpen: false, openTime: "09:00", closeTime: "18:00" },
    ] as never);
    const slots = await new GetAvailableSlotsUseCase().execute("shop-1", "svc-1", "2027-03-06");
    expect(slots).toEqual([]);
  });

  it("não duplica horários quando a madrugada herdada encosta na abertura do dia", async () => {
    vi.mocked(prisma.schedule.findMany).mockResolvedValue([
      { dayOfWeek: 4, isOpen: true, openTime: "20:00", closeTime: "10:00" }, // vai até 10:00 de sexta
      { dayOfWeek: 5, isOpen: true, openTime: "09:00", closeTime: "11:00" },
    ] as never);
    const slots = await new GetAvailableSlotsUseCase().execute("shop-1", "svc-1", FRIDAY);
    const times = slots.map((slot: { time: string }) => slot.time);
    expect(new Set(times).size).toBe(times.length);
    expect(times[times.length - 1]).toBe("10:30");
  });
});
