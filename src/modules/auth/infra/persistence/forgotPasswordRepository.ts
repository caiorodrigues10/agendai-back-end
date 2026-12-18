import { prisma } from "@/libs/prismaClient";

export const forgotPasswordRepository = {
  findUser(normalizedEmail: string) {
    return prisma.user.findFirst({
      where: { email: { equals: normalizedEmail, mode: "insensitive" } },
    });
  },
  updateAllPasswordResetToken(userEmail: string) {
    return prisma.passwordResetToken.updateMany({
      where: { email: userEmail, usedAt: null },
      data: { usedAt: new Date() },
    });
  },
  createPasswordResetTokenForResetRequest({
    userEmail,
    tokenHash,
    expiresAt,
  }: {
    userEmail: string;
    tokenHash: string;
    expiresAt: Date;
  }) {
    return prisma.passwordResetToken.create({
      data: { email: userEmail, token: tokenHash, expiresAt },
    });
  },
};
