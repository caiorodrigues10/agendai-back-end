import { prisma } from "@/libs/prismaClient";

export const crmUseCasesRepository = {
  findUserForAssertCrmAccess(userId: string) {
    return prisma.user.findUnique({ where: { id: userId }, select: { permissions: true } });
  },
  findBarbershop(barbershopId: string) {
    return prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: { latitude: true, longitude: true },
    });
  },
  listDailyWeatherLog(barbershopId: string) {
    return prisma.dailyWeatherLog.findMany({
      where: { barbershopId, date: { gte: new Date(Date.now() - 365 * 86_400_000) } },
      orderBy: { date: "asc" },
    });
  },
  listCrmFinancialEvent(barbershopId: string) {
    return prisma.crmFinancialEvent.findMany({
      where: { barbershopId, occurredAt: { gte: new Date(Date.now() - 365 * 86_400_000) } },
    });
  },
  listAppointment(barbershopId: string) {
    return prisma.appointment.findMany({
      where: {
        barbershopId,
        status: { in: ["CONFIRMED", "CHECKED_IN"] },
        date: { gte: new Date() },
      },
      select: { date: true, service: { select: { price: true } } },
    });
  },
};
