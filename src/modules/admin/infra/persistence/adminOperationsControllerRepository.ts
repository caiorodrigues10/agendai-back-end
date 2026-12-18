import { prisma } from "@/libs/prismaClient";

export const adminOperationsControllerRepository = {
  countErrors24h(since24h: Date) {
    return prisma.errorLog.count({ where: { createdAt: { gte: since24h } } });
  },
  countErrors5xx24h(since24h: Date) {
    return prisma.errorLog.count({
      where: { createdAt: { gte: since24h }, statusCode: { gte: 500 } },
    });
  },
  countErrors5xxLastHour(since1h: Date) {
    return prisma.errorLog.count({
      where: { createdAt: { gte: since1h }, statusCode: { gte: 500 } },
    });
  },
  groupErrorsByStatus(since24h: Date) {
    return prisma.errorLog.groupBy({
      by: ["statusCode"],
      where: { createdAt: { gte: since24h } },
      _count: { _all: true },
      orderBy: { _count: { statusCode: "desc" } },
      take: 6,
    });
  },
  groupTopPaths(since24h: Date) {
    return prisma.errorLog.groupBy({
      by: ["path", "method"],
      where: { createdAt: { gte: since24h } },
      _count: { _all: true },
      orderBy: { _count: { path: "desc" } },
      take: 6,
    });
  },
  countCronFailures24h(since24h: Date) {
    return prisma.cronRun.count({
      where: { status: "FAILED", startedAt: { gte: since24h } },
    });
  },
  countCronRunning() {
    return prisma.cronRun.count({ where: { status: "RUNNING" } });
  },
  listCronRunForHealth() {
    return prisma.cronRun.findMany({
      where: { status: "FAILED" },
      orderBy: { startedAt: "desc" },
      take: 5,
      select: { id: true, jobName: true, startedAt: true, error: true },
    });
  },
  countWhatsapp24h(since24h: Date) {
    return prisma.notificationDelivery.count({
      where: { channel: "WHATSAPP", createdAt: { gte: since24h } },
    });
  },
  countWhatsappFailed24h(
    since24h: Date,
    FAILED_DELIVERY_STATUSES: import("@prisma/client").$Enums.NotificationDeliveryStatus[]
  ) {
    return prisma.notificationDelivery.count({
      where: {
        channel: "WHATSAPP",
        createdAt: { gte: since24h },
        status: { in: FAILED_DELIVERY_STATUSES },
      },
    });
  },
  countEmail24h(since24h: Date) {
    return prisma.notificationDelivery.count({
      where: { channel: "EMAIL", createdAt: { gte: since24h } },
    });
  },
  countEmailFailed24h(
    since24h: Date,
    FAILED_DELIVERY_STATUSES: import("@prisma/client").$Enums.NotificationDeliveryStatus[]
  ) {
    return prisma.notificationDelivery.count({
      where: {
        channel: "EMAIL",
        createdAt: { gte: since24h },
        status: { in: FAILED_DELIVERY_STATUSES },
      },
    });
  },
  countOutboxPending() {
    return prisma.notificationOutbox.count({ where: { status: "PENDING" } });
  },
  countOutboxFailed() {
    return prisma.notificationOutbox.count({ where: { status: "FAILED" } });
  },
};
