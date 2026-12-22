import type { Prisma } from "@prisma/client";
import { prisma } from "@/libs/prismaClient";

export const appointmentQueriesRepository = {
  findBarbershopForShop(barbershopId: string) {
    return prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: {
        timezone: true,
        active: true,
        operationMode: true,
        manualStatus: true,
        manualStatusSetAt: true,
        openingMode: true,
        queueClosedAt: true,
      },
    });
  },
  findService(serviceId: string, barbershopId: string) {
    return prisma.service.findFirst({
      where: { id: serviceId, barbershopId, active: true },
      select: { avgTimeMinutes: true, publicBookable: true },
    });
  },
  listSchedule(where: NonNullable<Prisma.ScheduleFindManyArgs["where"]>) {
    return prisma.schedule.findMany({ where });
  },
  listUserForStaff(barbershopId: string, staffId: string | undefined) {
    return prisma.user.findMany({
      where: {
        barbershopId,
        active: true,
        role: { in: ["OWNER", "EMPLOYEE"] },
        ...(staffId ? { id: staffId } : {}),
      },
      select: { id: true },
      orderBy: { id: "asc" },
    });
  },
  listAppointment({
    barbershopId,
    day,
    next,
    staffId,
    excludeId,
  }: {
    barbershopId: string;
    day: Date;
    next: Date;
    staffId: string | undefined;
    excludeId?: string;
  }) {
    return prisma.appointment.findMany({
      where: {
        barbershopId,
        date: { gte: day, lt: next },
        status: "CONFIRMED",
        ...(excludeId ? { id: { not: excludeId } } : {}),
        ...(staffId ? { OR: [{ staffId }, { staffId: null }] } : {}),
      },
      select: { time: true, staffId: true, service: { select: { avgTimeMinutes: true } } },
    });
  },
  listCalendarBlock({
    barbershopId,
    next,
    day,
    staffId,
  }: {
    barbershopId: string;
    next: Date;
    day: Date;
    staffId: string | undefined;
  }) {
    return prisma.calendarBlock.findMany({
      where: {
        barbershopId,
        startAt: { lt: next },
        endAt: { gt: day },
        ...(staffId ? { OR: [{ staffId }, { staffId: null }] } : {}),
      },
      select: { staffId: true, startAt: true, endAt: true },
    });
  },
  findAppointmentPolicy(barbershopId: string) {
    return prisma.appointmentPolicy.findUnique({
      where: { barbershopId },
      select: { bookingNoticeMinutes: true },
    });
  },
};
