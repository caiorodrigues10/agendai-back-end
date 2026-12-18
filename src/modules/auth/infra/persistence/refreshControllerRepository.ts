import type { Prisma } from "@prisma/client";
import { prisma } from "@/libs/prismaClient";

export const refreshControllerRepository = {
  findUserSessionForSessionRow(decodedSid: string) {
    return prisma.userSession.findUnique({
      where: { id: decodedSid },
      select: { revokedAt: true, expiresAt: true },
    });
  },
  deleteAllRefreshToken(refreshToken: string) {
    return prisma.refreshToken.deleteMany({ where: { token: refreshToken, purpose: "session" } });
  },
  createRefreshTokenForRotated(data: NonNullable<Prisma.RefreshTokenCreateArgs["data"]>) {
    return prisma.refreshToken.create({ data });
  },
  updateAllUserSession({
    where,
    data,
  }: {
    where: NonNullable<Prisma.UserSessionUpdateManyArgs["where"]>;
    data: NonNullable<Prisma.UserSessionUpdateManyArgs["data"]>;
  }) {
    return prisma.userSession.updateMany({ where, data });
  },
};
