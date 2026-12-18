import { prisma } from "@/libs/prismaClient";

export const resetPasswordRepository = {
  findPasswordResetTokenForResetToken(tokenHash: string) {
    return prisma.passwordResetToken.findUnique({
      where: { token: tokenHash },
    });
  },
};
