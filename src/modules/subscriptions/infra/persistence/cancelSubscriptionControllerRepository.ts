import type { Prisma } from "@prisma/client";
import { prisma } from "@/libs/prismaClient";

export const cancelSubscriptionControllerRepository = {
  createAuditLog(data: NonNullable<Prisma.AuditLogCreateArgs["data"]>) {
    return prisma.auditLog.create({ data });
  },
};
