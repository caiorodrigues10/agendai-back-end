import { prisma } from "@/libs/prismaClient";

export const logoutRepository = {
  deleteAllRefreshTokenForResult(userId: string, refreshToken: string) {
    return prisma.refreshToken.deleteMany({
      where: { userId, token: refreshToken, purpose: "session" },
    });
  },
  findUserSession(sid: string) {
    return prisma.userSession.findUnique({
      where: { id: sid },
      select: {
        id: true,
        userId: true,
        revokedAt: true,
        refreshTokenId: true,
        rememberedTokenId: true,
      },
    });
  },
  deleteAllRefreshTokenForRevokeRememberedDevice(userId: string) {
    return prisma.refreshToken.deleteMany({
      where: { userId, purpose: "remembered_device" },
    });
  },
};
