import { prisma } from "@/libs/prismaClient";

export const createUserRepository = {
  findBarbershop(dataBarbershopId: string) {
    return prisma.barbershop.findUnique({
      where: { id: dataBarbershopId },
      select: { name: true },
    });
  },
};
