import { prisma } from "@/libs/prismaClient";

export const deleteAccountRepository = {
  findUser(dataUserId: string) {
    return prisma.user.findUnique({
      where: { id: dataUserId },
      select: {
        id: true,
        name: true,
        email: true,
        cpf: true,
        googleSub: true,
        active: true,
        deletedAt: true,
        password: true,
        barbershopId: true,
        role: true,
      },
    });
  },
};
