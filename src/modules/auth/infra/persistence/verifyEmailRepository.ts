import { prisma } from "@/libs/prismaClient";

export const verifyEmailRepository = {
  findVerificationTokenForVt(token: string) {
    return prisma.verificationToken.findUnique({
      where: { token: token.trim() },
    });
  },
};
