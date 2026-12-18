import { prisma } from "@/libs/prismaClient";

export const resendVerificationEmailRepository = {
  findUser(userId: string) {
    return prisma.user.findUnique({ where: { id: userId } });
  },
  createVerificationToken({
    token,
    inputUserId,
    expiresAt,
  }: {
    token: string;
    inputUserId: string;
    expiresAt: Date;
  }) {
    return prisma.verificationToken.create({
      data: {
        token,
        userId: inputUserId,
        expiresAt,
      },
    });
  },
};
