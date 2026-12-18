import { prisma } from "@/libs/prismaClient";

export const getWeatherInsightsRepository = {
  findBarbershop(barbershopId: string) {
    return prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: { latitude: true, longitude: true, name: true, city: true },
    });
  },
  listDailyWeatherLogForHistoricalLogs(barbershopId: string) {
    return prisma.dailyWeatherLog.findMany({
      where: {
        barbershopId,
        date: { gte: new Date(Date.now() - 365 * 24 * 60 * 60 * 1000) },
      },
      orderBy: { date: "asc" },
      select: {
        date: true,
        queueCount: true,
        appointmentCount: true,
        revenue: true,
        precipitationMm: true,
        precipitationPct: true,
        temperatureMax: true,
        temperatureMin: true,
        windSpeedMax: true,
        humidity: true,
        weatherCode: true,
      },
    });
  },
};
