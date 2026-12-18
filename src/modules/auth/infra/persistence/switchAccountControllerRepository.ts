import { prisma } from "@/libs/prismaClient";

export const switchAccountControllerRepository = {
  createRefreshTokenForSessionTokenRow({
    newSessionToken,
    userId,
    refreshExpiresMs,
  }: {
    newSessionToken: string;
    userId: string;
    refreshExpiresMs: number;
  }) {
    return prisma.refreshToken.create({
      data: {
        token: newSessionToken,
        userId,
        purpose: "session",
        expiresAt: new Date(Date.now() + refreshExpiresMs),
      },
    });
  },
};
