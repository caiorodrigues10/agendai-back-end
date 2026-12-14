import { prisma } from "@/libs/prismaClient";
import type { Barbershop, Schedule } from "@prisma/client";
import {
  computeShopOpenState,
  previousWeekday,
  weekdayInTimeZone,
  ymdInTimeZone,
  type ShopOpenState,
} from "./shopOpenState";

export function utcDateFromYmd(ymd: string): Date {
  return new Date(`${ymd}T00:00:00.000Z`);
}

export async function getShopOpenState(
  barbershopId: string,
  opts?: { dateYmd?: string; now?: Date; forDateOnly?: boolean },
  loaded?: {
    shop: Pick<
      Barbershop,
      "timezone" | "manualStatus" | "manualStatusSetAt" | "openingMode" | "queueClosedAt"
    >;
    schedules: Pick<Schedule, "dayOfWeek" | "isOpen" | "openTime" | "closeTime">[];
  }
): Promise<ShopOpenState> {
  const now = opts?.now ?? new Date();
  const shop =
    loaded?.shop ??
    (await prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: {
        timezone: true,
        manualStatus: true,
        manualStatusSetAt: true,
        openingMode: true,
        queueClosedAt: true,
      },
    }));
  if (!shop) {
    return { open: false, reason: "SCHEDULE", queueClosed: false };
  }

  const timeZone = shop.timezone || "America/Sao_Paulo";
  const targetYmd = opts?.dateYmd ?? ymdInTimeZone(now, timeZone);
  const targetDate = utcDateFromYmd(targetYmd);
  const weekday = weekdayInTimeZone(targetDate, "UTC");

  // Hoje + ontem: expediente que passa da meia-noite (ex.: 09:00–01:00)
  // continua valendo na madrugada do dia seguinte.
  const prevWeekday = previousWeekday(weekday);
  const rows =
    loaded?.schedules ??
    (await prisma.schedule.findMany({
      where: { barbershopId, dayOfWeek: { in: [weekday, prevWeekday] } },
      select: { dayOfWeek: true, isOpen: true, openTime: true, closeTime: true },
    }));
  const toHours = (row?: { isOpen: boolean; openTime: string; closeTime: string }) =>
    row ? { isOpen: row.isOpen, openTime: row.openTime, closeTime: row.closeTime } : null;
  const weekly = toHours(rows.find((row: { dayOfWeek: number }) => row.dayOfWeek === weekday));
  const previousWeekly = toHours(
    rows.find((row: { dayOfWeek: number }) => row.dayOfWeek === prevWeekday)
  );

  return computeShopOpenState({
    now,
    timeZone,
    dateYmd: targetYmd,
    forDateOnly: opts?.forDateOnly,
    manualStatus: shop.manualStatus,
    manualStatusSetAt: shop.manualStatusSetAt,
    openingMode: shop.openingMode,
    queueClosedAt: shop.queueClosedAt,
    weekly,
    previousWeekly,
  });
}
