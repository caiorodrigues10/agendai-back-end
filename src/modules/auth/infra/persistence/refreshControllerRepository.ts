import type { RefreshToken, RefreshTokenPurpose } from "@prisma/client";
import { prisma } from "@/libs/prismaClient";

export const refreshControllerRepository = {
  findSession(sid: string) {
    return prisma.userSession.findUnique({
      where: { id: sid },
      select: { userId: true, revokedAt: true, expiresAt: true, refreshTokenId: true },
    });
  },
  findToken(userId: string, purpose: RefreshTokenPurpose, key: { id: string } | { token: string }) {
    return prisma.refreshToken.findFirst({ where: { userId, purpose, ...key } });
  },
  rotate(record: RefreshToken, nextToken: string, expiresAt: Date) {
    const now = new Date();
    // Mantém o vínculo da UserSession. Só a primeira aba com o valor antigo vence.
    return prisma.refreshToken.updateMany({
      where: {
        id: record.id,
        userId: record.userId,
        purpose: "session",
        token: record.token,
        expiresAt: { gt: now },
      },
      data: { token: nextToken, createdAt: now, expiresAt },
    });
  },
  extendSession(sid: string, record: RefreshToken, expiresAt: Date) {
    return prisma.userSession.updateMany({
      where: { id: sid, userId: record.userId, refreshTokenId: record.id, revokedAt: null },
      data: { lastSeenAt: new Date(), expiresAt },
    });
  },
};
