import { prisma } from "@/libs/prismaClient";

export const switchAccountControllerRepository = {
  findUser(id: string) {
    return prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        barbershopId: true,
        cpf: true,
        emailVerified: true,
        avatarUrl: true,
        active: true,
        deletedAt: true,
        permissions: true,
      },
    });
  },
};
