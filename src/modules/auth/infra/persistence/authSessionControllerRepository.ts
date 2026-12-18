import type { Prisma } from "@prisma/client";
import { prisma } from "@/libs/prismaClient";

const ownSelect = {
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
} as const;

export const authSessionControllerRepository = {
  listUserSessionForList(where: NonNullable<Prisma.UserSessionFindManyArgs["where"]>) {
    return prisma.userSession.findMany({
      where,
      orderBy: { lastSeenAt: "desc" },
      take: 50,
      select: ownSelect,
    });
  },
  findUserSessionForRevoke(where: NonNullable<Prisma.UserSessionFindUniqueArgs["where"]>) {
    return prisma.userSession.findUnique({ where, select: ownSelect });
  },
  createAuditLogForRevoke(data: NonNullable<Prisma.AuditLogCreateArgs["data"]>) {
    return prisma.auditLog.create({ data });
  },
  createAuditLogForRevokeOthers(data: NonNullable<Prisma.AuditLogCreateArgs["data"]>) {
    return prisma.auditLog.create({ data });
  },
};
