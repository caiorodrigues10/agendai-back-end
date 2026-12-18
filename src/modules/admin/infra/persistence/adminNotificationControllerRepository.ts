import type { Prisma } from "@prisma/client";
import { prisma } from "@/libs/prismaClient";

export const adminNotificationControllerRepository = {
  listAdminNotificationForList({
    where,
    skip,
    take,
  }: {
    where: Prisma.AdminNotificationWhereInput;
    skip: number;
    take: number;
  }) {
    return prisma.adminNotification.findMany({
      where,
      skip,
      take,
      orderBy: { createdAt: "desc" },
    });
  },
  countTotal(where: Prisma.AdminNotificationWhereInput) {
    return prisma.adminNotification.count({ where });
  },
  countUnread() {
    return prisma.adminNotification.count({ where: { read: false } });
  },
  countAdminNotificationForUnreadCount() {
    return prisma.adminNotification.count({ where: { read: false } });
  },
  updateAllAdminNotificationForMarkAllRead() {
    return prisma.adminNotification.updateMany({
      where: { read: false },
      data: { read: true },
    });
  },
  findAdminNotificationForMarkRead(id: string) {
    return prisma.adminNotification.findUnique({ where: { id } });
  },
  updateAdminNotificationForMarkRead(id: string) {
    return prisma.adminNotification.update({
      where: { id },
      data: { read: true },
    });
  },
};
