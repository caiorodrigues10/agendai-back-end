import type { Prisma } from "@prisma/client";
import { prisma } from "@/libs/prismaClient";

export const getOrganizationDashboardRepository = {
  listUserForResolveAcessos(where: NonNullable<Prisma.UserFindManyArgs["where"]>) {
    return prisma.user.findMany({ where, select: { barbershopId: true } });
  },
  listFila(ids: string[], menorInicioDoDia: Date) {
    return prisma.queueItem.findMany({
      where: {
        barbershopId: { in: ids },
        status: { in: ["WAITING", "IN_CHAIR"] },
        joinedAt: { gte: menorInicioDoDia },
      },
      select: { barbershopId: true, joinedAt: true, status: true },
    });
  },
  listAppointmentForLoadLote(ids: string[], datasDeHoje: Date[]) {
    return prisma.appointment.findMany({
      where: {
        barbershopId: { in: ids },
        status: "CONFIRMED",
        date: { in: datasDeHoje },
      },
      select: {
        barbershopId: true,
        date: true,
        time: true,
        service: { select: { avgTimeMinutes: true } },
      },
    });
  },
  listScheduleForLoadLote(ids: string[], diasDaSemana: number[]) {
    return prisma.schedule.findMany({
      where: { barbershopId: { in: ids }, dayOfWeek: { in: diasDaSemana } },
      select: {
        barbershopId: true,
        dayOfWeek: true,
        isOpen: true,
        openTime: true,
        closeTime: true,
      },
    });
  },
  listConcluida({
    fullIds,
    menorRangeStart,
    now,
  }: {
    fullIds: string[];
    menorRangeStart: Date;
    now: Date;
  }) {
    return prisma.queueItem.findMany({
      where: {
        barbershopId: { in: fullIds },
        status: "COMPLETED",
        completedAt: { gte: menorRangeStart, lte: now },
      },
      select: {
        barbershopId: true,
        completedAt: true,
        finalPrice: true,
        service: { select: { price: true } },
      },
    });
  },
};
