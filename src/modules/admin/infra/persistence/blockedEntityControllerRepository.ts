import type { Prisma } from "@prisma/client";
import { prisma } from "@/libs/prismaClient";

export const blockedEntityControllerRepository = {
  listBlockedEntityForList({
    where,
    skip,
    take,
  }: {
    where: Prisma.BlockedEntityWhereInput;
    skip: number;
    take: number;
  }) {
    return prisma.blockedEntity.findMany({
      where,
      skip,
      take,
      orderBy: { createdAt: "desc" },
    });
  },
  countBlockedEntityForList(where: Prisma.BlockedEntityWhereInput) {
    return prisma.blockedEntity.count({ where });
  },
  findBlockedEntityForGet(id: string) {
    return prisma.blockedEntity.findUnique({ where: { id } });
  },
  createAuditLogForBlock(data: NonNullable<Prisma.AuditLogCreateArgs["data"]>) {
    return prisma.auditLog.create({ data });
  },
  findBlockedEntityForUnblock(id: string) {
    return prisma.blockedEntity.findUnique({ where: { id } });
  },
  createAuditLogForUnblock(data: NonNullable<Prisma.AuditLogCreateArgs["data"]>) {
    return prisma.auditLog.create({ data });
  },
};
