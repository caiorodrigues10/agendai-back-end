import { prisma } from "@/libs/prismaClient";

export const registerGoogleRepository = {
  findUserForExistingEmail(email: string) {
    return prisma.user.findFirst({
      where: { email: { equals: email, mode: "insensitive" } },
    });
  },
  findUserForExistingGoogle(googleSub: string) {
    return prisma.user.findFirst({
      where: { googleSub },
      select: { id: true },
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
};
