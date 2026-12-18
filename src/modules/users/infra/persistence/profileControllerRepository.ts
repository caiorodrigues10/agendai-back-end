import type { Prisma } from "@prisma/client";
import { prisma } from "@/libs/prismaClient";

export const profileControllerRepository = {
  findCurrent(where: NonNullable<Prisma.UserFindUniqueArgs["where"]>) {
    return prisma.user.findUnique({ where });
  },
  findDuplicate(where: NonNullable<Prisma.UserFindFirstArgs["where"]>) {
    return prisma.user.findFirst({ where });
  },
  updateUserForUpdate({
    where,
    data,
  }: {
    where: NonNullable<Prisma.UserUpdateArgs["where"]>;
    data: NonNullable<Prisma.UserUpdateArgs["data"]>;
  }) {
    return prisma.user.update({
      where,
      data,
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        barbershopId: true,
        active: true,
        avatarUrl: true,
        permissions: true,
      },
    });
  },
};
