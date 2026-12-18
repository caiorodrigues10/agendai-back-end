import type { Prisma } from "@prisma/client";
import { prisma } from "@/libs/prismaClient";

const sessionSelect = {
  id: true,
  userId: true,
  barbershopId: true,
  deviceLabel: true,
  ipAddress: true,
  userAgent: true,
  createdAt: true,
  lastSeenAt: true,
  expiresAt: true,
  revokedAt: true,
  revokedReason: true,
  refreshTokenId: true,
  rememberedTokenId: true,
  user: { select: { id: true, name: true, email: true, role: true, active: true } },
} as const;

export const adminSessionControllerRepository = {
  listUserSessionForList({
    where,
    skip,
    take,
  }: {
    where: NonNullable<Prisma.UserSessionFindManyArgs["where"]>;
    skip: number;
    take: number;
  }) {
    return prisma.userSession.findMany({
      where,
      skip,
      take,
      orderBy: { lastSeenAt: "desc" },
      select: sessionSelect,
    });
  },
  countUserSessionForList(where: Record<string, unknown>) {
    return prisma.userSession.count({ where });
  },
  findUserSessionForRevoke(where: NonNullable<Prisma.UserSessionFindUniqueArgs["where"]>) {
    return prisma.userSession.findUnique({ where, select: sessionSelect });
  },
  createAuditLogForRevoke(data: NonNullable<Prisma.AuditLogCreateArgs["data"]>) {
    return prisma.auditLog.create({ data });
  },
  findUser(targetId: string) {
    return prisma.user.findUnique({
      where: { id: targetId },
      select: { id: true, role: true, name: true, barbershopId: true },
    });
  },
  createAuditLogForRevokeAllForUser(data: NonNullable<Prisma.AuditLogCreateArgs["data"]>) {
    return prisma.auditLog.create({ data });
  },
};
