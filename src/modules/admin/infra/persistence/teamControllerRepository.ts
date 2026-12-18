import { prisma } from "@/libs/prismaClient";

export const teamControllerRepository = {
  findInternalInvitationForGetInvitationInfo(tokenHash: string) {
    return prisma.internalInvitation.findFirst({
      where: { tokenHash, status: "PENDING" },
      select: { id: true, email: true, expiresAt: true },
    });
  },
};
