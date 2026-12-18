import { prisma } from "@/libs/prismaClient";

export const adminDashboardControllerRepository = {
  listBarbershopForBuildChartData(rangeStart: Date, rangeEnd: Date) {
    return prisma.barbershop.findMany({
      where: { createdAt: { gte: rangeStart, lt: rangeEnd } },
      select: { createdAt: true },
    });
  },
  listAppointmentForBuildChartData(rangeStart: Date, rangeEnd: Date) {
    return prisma.appointment.findMany({
      where: { createdAt: { gte: rangeStart, lt: rangeEnd } },
      select: { createdAt: true },
    });
  },
  listQueueItemForBuildChartData(rangeStart: Date, rangeEnd: Date) {
    return prisma.queueItem.findMany({
      where: { status: "COMPLETED", joinedAt: { gte: rangeStart, lt: rangeEnd } },
      select: { joinedAt: true },
    });
  },
  countTotalBarbershops() {
    return prisma.barbershop.count();
  },
  countActiveBarbershops() {
    return prisma.barbershop.count({ where: { active: true } });
  },
  countUserForGetDashboard() {
    return prisma.user.count({ where: { role: { in: ["OWNER", "EMPLOYEE"] } } });
  },
  countNewInPeriod(startDate: Date) {
    return prisma.barbershop.count({ where: { createdAt: { gte: startDate } } });
  },
  countNewInPrevPeriod(prevStart: Date, startDate: Date) {
    return prisma.barbershop.count({ where: { createdAt: { gte: prevStart, lt: startDate } } });
  },
  listBarbershopForGetDashboard() {
    return prisma.barbershop.findMany({
      take: 5,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: {
        id: true,
        name: true,
        whatsapp: true,
        active: true,
        approvalStatus: true,
        createdAt: true,
        address: true,
        _count: { select: { users: true } },
      },
    });
  },
};
