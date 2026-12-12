import type { NotificationChannel, NotificationDeliveryStatus } from "@prisma/client";
import { prisma } from "@/libs/prismaClient";

interface DeliveryQuery {
  barbershopId?: string;
  channel?: NotificationChannel;
  status?: NotificationDeliveryStatus;
  type?: string;
  from?: Date;
  to?: Date;
  page: number;
  limit: number;
}

export async function listDeliveries(query: DeliveryQuery) {
  const { barbershopId } = query;
  const dateRange = query.from || query.to
    ? { ...(query.from ? { gte: query.from } : {}), ...(query.to ? { lte: query.to } : {}) }
    : undefined;
  const where = {
    ...(barbershopId ? { barbershopId } : {}),
    ...(query.channel ? { channel: query.channel } : {}),
    ...(query.status ? { status: query.status } : {}),
    ...(query.type ? { type: query.type } : {}),
    ...(dateRange ? { createdAt: dateRange } : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.notificationDelivery.count({ where }),
    prisma.notificationDelivery.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (query.page - 1) * query.limit,
      take: query.limit,
      select: {
        id: true,
        barbershopId: true,
        channel: true,
        type: true,
        status: true,
        destinationMasked: true,
        attemptCount: true,
        errorCode: true,
        errorMessage: true,
        createdAt: true,
        queuedAt: true,
        sentAt: true,
        deliveredAt: true,
        readAt: true,
        failedAt: true,
        barbershop: { select: { name: true } },
      },
    }),
  ]);
  return {
    data: rows.map(({ barbershop, ...row }: (typeof rows)[number]) => ({
      ...row,
      barbershopName: barbershop?.name ?? null,
      lastErrorCode: row.errorCode,
      lastErrorMessage: row.errorMessage,
    })),
    meta: {
      total,
      page: query.page,
      limit: query.limit,
      totalPages: Math.max(1, Math.ceil(total / query.limit)),
    },
  };
}
