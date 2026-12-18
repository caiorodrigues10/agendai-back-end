import { prisma } from "@/libs/prismaClient";

export const checkCpfRepository = {
  findUserForExisting(cpf: string) {
    return prisma.user.findFirst({
      where: { cpf },
      select: { id: true },
    });
  },
};
