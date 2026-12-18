import type { Prisma } from "@prisma/client";
import { prisma } from "@/libs/prismaClient";

export const adminAuditLogControllerRepository = {
  listBarbershopForShops(unique: string[]) {
    return prisma.barbershop.findMany({
      where: { id: { in: unique } },
      select: { id: true, name: true },
    });
  },
  listAuditLogForAuditCsvRows({
    where,
    take,
    cursor,
    orderBy,
  }: {
    where: NonNullable<Prisma.AuditLogFindManyArgs["where"]>;
    take: number;
    cursor: string | undefined | null;
    orderBy: NonNullable<Prisma.AuditLogFindManyArgs["orderBy"]>;
  }) {
    return prisma.auditLog.findMany({
      where,
      take,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      orderBy,
      select: {
        id: true,
        userId: true,
        action: true,
        resource: true,
        resourceId: true,
        details: true,
        ipAddress: true,
        barbershopId: true,
        createdAt: true,
      },
    });
  },
  listUser(unique: string[]) {
    return prisma.user.findMany({
      where: { id: { in: unique } },
      select: { id: true, name: true, email: true },
    });
  },
  listAuditLogForList({
    where,
    page,
    limit,
  }: {
    where: Prisma.AuditLogWhereInput;
    page: number;
    limit: number;
  }) {
    return prisma.auditLog.findMany({
      where,
      skip: (page - 1) * limit,
      take: limit,
      orderBy: { createdAt: "desc" },
    });
  },
  countAuditLogForList(where: Prisma.AuditLogWhereInput) {
    return prisma.auditLog.count({ where });
  },
  groupResource() {
    return prisma.auditLog.groupBy({ by: ["resource"], orderBy: { resource: "asc" } });
  },
  groupUserId() {
    return prisma.auditLog.groupBy({ by: ["userId"] });
  },
  groupShopId() {
    return prisma.auditLog.groupBy({
      by: ["barbershopId"],
      where: { barbershopId: { not: null } },
    });
  },
  listBarbershopForFacets(shopIds: string[]) {
    return prisma.barbershop.findMany({
      where: { id: { in: shopIds } },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    });
  },
  listAuditLogForAlerts(since: Date, ALERTS_TAKE: 200) {
    return prisma.auditLog.findMany({
      where: { createdAt: { gte: since } },
      orderBy: { createdAt: "desc" },
      take: ALERTS_TAKE,
    });
  },
};
