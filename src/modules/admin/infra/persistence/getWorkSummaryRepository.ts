import { prisma } from "@/libs/prismaClient";

export const getWorkSummaryRepository = {
  listMyOpenTickets(userId: string) {
    return prisma.ticket.findMany({
      where: {
        assignedToId: userId,
        status: { in: ["OPEN", "IN_PROGRESS", "WAITING_SHOP"] },
      },
      select: {
        id: true,
        protocol: true,
        title: true,
        priority: true,
        status: true,
        createdAt: true,
        barbershop: { select: { name: true } },
      },
      orderBy: [{ priority: "desc" }, { createdAt: "asc" }],
      take: 10,
    });
  },
  listMyOverdueTasks(userId: string, now: Date) {
    return prisma.task.findMany({
      where: {
        assignedToId: userId,
        status: { in: ["TODO", "IN_PROGRESS", "BLOCKED"] },
        dueDate: { lt: now },
      },
      select: {
        id: true,
        title: true,
        priority: true,
        status: true,
        dueDate: true,
        barbershop: { select: { name: true } },
      },
      orderBy: [{ priority: "desc" }, { dueDate: "asc" }],
      take: 10,
    });
  },
  listMyTodayTasks({
    userId,
    todayStart,
    tomorrowStart,
  }: {
    userId: string;
    todayStart: Date;
    tomorrowStart: Date;
  }) {
    return prisma.task.findMany({
      where: {
        assignedToId: userId,
        status: { in: ["TODO", "IN_PROGRESS"] },
        dueDate: { gte: todayStart, lt: tomorrowStart },
      },
      select: {
        id: true,
        title: true,
        priority: true,
        status: true,
        dueDate: true,
      },
      orderBy: [{ priority: "desc" }, { dueDate: "asc" }],
      take: 10,
    });
  },
  listUnassignedTickets() {
    return prisma.ticket.findMany({
      where: {
        status: { in: ["OPEN", "WAITING_SHOP"] },
        assignedToId: null,
      },
      select: {
        id: true,
        protocol: true,
        title: true,
        priority: true,
        status: true,
        channel: true,
        createdAt: true,
        barbershop: { select: { name: true } },
      },
      orderBy: [{ priority: "desc" }, { createdAt: "asc" }],
      take: 10,
    });
  },
  listTicketHistory(userId: string) {
    return prisma.ticketHistory.findMany({
      where: {
        ticket: {
          OR: [{ assignedToId: userId }, { createdById: userId }],
        },
      },
      select: {
        id: true,
        field: true,
        oldValue: true,
        newValue: true,
        createdAt: true,
        actor: { select: { name: true } },
        ticket: { select: { protocol: true, title: true } },
      },
      orderBy: { createdAt: "desc" },
      take: 15,
    });
  },
  countTotalOpenTickets(userId: string) {
    return prisma.ticket.count({
      where: { assignedToId: userId, status: { in: ["OPEN", "IN_PROGRESS", "WAITING_SHOP"] } },
    });
  },
  countTotalInProgressTickets(userId: string) {
    return prisma.ticket.count({
      where: { assignedToId: userId, status: "IN_PROGRESS" },
    });
  },
  countMyActiveTasks(userId: string) {
    return prisma.task.count({
      where: { assignedToId: userId, status: { in: ["TODO", "IN_PROGRESS", "BLOCKED"] } },
    });
  },
  countMyCompletedToday(userId: string, todayStart: Date) {
    return prisma.task.count({
      where: {
        assignedToId: userId,
        status: "DONE",
        completedAt: { gte: todayStart },
      },
    });
  },
};
