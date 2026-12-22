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
  deleteRememberedDeviceToken(userId: string, token: string) {
    return prisma.refreshToken.deleteMany({
      where: { userId, token, purpose: "remembered_device" },
    });
  },
};
