import { prisma } from "@/libs/prismaClient";

export const registerRepository = {
  findUserForExistingEmail(email: string) {
    return prisma.user.findFirst({
      where: { email: { equals: email, mode: "insensitive" } },
    });
  },
  findUserForExistingCpf(normalizedCpf: string) {
    return prisma.user.findFirst({ where: { cpf: normalizedCpf } });
  },
  findBarbershopForExistingShop(normalizedCnpj: string) {
    return prisma.barbershop.findFirst({
      where: { cnpj: normalizedCnpj },
      select: { id: true },
    });
  },
  deleteAllRefreshToken(inputUserId: string) {
    return prisma.refreshToken.deleteMany({
      where: { userId: inputUserId, expiresAt: { lt: new Date() } },
    });
  },
  createRefreshToken({
    refreshToken,
    inputUserId,
    expiresAt,
  }: {
    refreshToken: string;
    inputUserId: string;
    expiresAt: Date;
  }) {
    return prisma.refreshToken.create({
      data: { token: refreshToken, userId: inputUserId, expiresAt },
    });
  },
};
