import { prisma } from "@/libs/prismaClient";
import { AppError } from "@/shared/errors/AppError";
import { shopDateKey, shopToday } from "@/modules/financial/ledger/shopTime";

const DAY_MS = 86_400_000;

function condition(log?: { precipitationMm: number | null; weatherCode: number | null }) {
  if (!log) return "unknown";
  const code = log.weatherCode;
  if (code === null) return "unknown";
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82) || code >= 95) return "rain";
  if ((code === 0 || code === 1) && (log.precipitationMm ?? 0) === 0) return "sun";
  return "other";
}

export class GetAppointmentReportUseCase {
  async execute(barbershopId: string, period: number) {
    const shop = await prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: { businessSegment: true, timezone: true, createdAt: true },
    });
    if (!shop || shop.businessSegment !== "BARBERSHOP") {
      throw new AppError("Relatório disponível para barbearias", 404);
    }

    const end = new Date(shopToday(shop.timezone));
    const start = new Date(end.getTime() - (period - 1) * DAY_MS);
    const date = { gte: start, lte: end };
    const [appointments, logs] = await Promise.all([
      prisma.appointment.findMany({
        where: { barbershopId, date },
        orderBy: [{ date: "desc" }, { time: "asc" }, { id: "asc" }],
        select: {
          id: true, date: true, time: true, customerName: true, status: true,
          service: { select: { id: true, name: true } },
        },
      }),
      prisma.dailyWeatherLog.findMany({
        where: { barbershopId, date: { gte: start, lt: end } },
        select: { date: true, precipitationMm: true, weatherCode: true },
      }),
    ]);

    const dayKey = (value: Date) => value.toISOString().slice(0, 10);
    const logsByDay = new Map(logs.map(log => [dayKey(log.date), log]));
    const appointmentsByDay = new Map<string, typeof appointments>();
    for (const appointment of appointments) {
      const key = dayKey(appointment.date);
      const items = appointmentsByDay.get(key) ?? [];
      items.push(appointment);
      appointmentsByDay.set(key, items);
    }

    const firstShopDay = shopDateKey(shop.createdAt, shop.timezone);
    const days = [];
    for (let time = end.getTime(); time >= start.getTime(); time -= DAY_MS) {
      const key = dayKey(new Date(time));
      const items = appointmentsByDay.get(key) ?? [];
      if (key < firstShopDay && items.length === 0) continue;
      const log = logsByDay.get(key);
      days.push({
        date: key,
        condition: condition(log),
        precipitationMm: log?.precipitationMm ?? null,
        appointments: items.map(({ date: _date, ...item }) => item),
      });
    }
    return { start: dayKey(start), end: dayKey(end), days };
  }
}
