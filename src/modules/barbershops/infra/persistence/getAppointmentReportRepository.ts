import { prisma } from "@/libs/prismaClient";

export const getAppointmentReportRepository = {
  findBarbershopForShop(barbershopId: string) {
    return prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: { businessSegment: true, timezone: true, createdAt: true },
    });
  },
  listAppointment(barbershopId: string, date: { gte: Date; lte: Date }) {
    return prisma.appointment.findMany({
      where: { barbershopId, date },
      orderBy: [{ date: "desc" }, { time: "asc" }, { id: "asc" }],
      select: {
        id: true,
        date: true,
        time: true,
        customerName: true,
        status: true,
        service: { select: { id: true, name: true } },
      },
    });
  },
  listDailyWeatherLog({
    barbershopId,
    start,
    end,
  }: {
    barbershopId: string;
    start: Date;
    end: Date;
  }) {
    return prisma.dailyWeatherLog.findMany({
      where: { barbershopId, date: { gte: start, lt: end } },
      select: { date: true, precipitationMm: true, weatherCode: true },
    });
  },
};
