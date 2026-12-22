import type { Prisma } from "@prisma/client";
import { prisma } from "@/libs/prismaClient";

export const switchShopControllerRepository = {
  findUser(where: NonNullable<Prisma.UserFindUniqueArgs["where"]>) {
    return prisma.user.findUnique({
      where,
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        barbershopId: true,
        emailVerified: true,
        active: true,
        deletedAt: true,
      },
    });
  },
  findBarbershopForShop(barbershopId: string) {
    return prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: { organizationId: true },
    });
  },
  createAuditLog(data: NonNullable<Prisma.AuditLogCreateArgs["data"]>) {
    return prisma.auditLog.create({ data });
  },
};
