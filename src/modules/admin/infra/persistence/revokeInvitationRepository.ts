import { prisma } from "@/libs/prismaClient";

export const revokeInvitationRepository = {
  findInternalInvitationForInvitation(invitationId: string) {
    return prisma.internalInvitation.findUnique({
      where: { id: invitationId },
      select: { id: true, status: true },
    });
  },
  updateInternalInvitation(invitationId: string) {
    return prisma.internalInvitation.update({
      where: { id: invitationId },
      data: { status: "REVOKED", revokedAt: new Date() },
    });
  },
};
