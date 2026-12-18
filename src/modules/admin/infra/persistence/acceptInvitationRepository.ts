import { prisma } from "@/libs/prismaClient";

export const acceptInvitationRepository = {
  findInternalInvitationForInvitation(tokenHash: string) {
    return prisma.internalInvitation.findFirst({
      where: { tokenHash, status: "PENDING" },
      select: { id: true, email: true, expiresAt: true, role: true, permissions: true },
    });
  },
  updateInternalInvitation(invitationId: string) {
    return prisma.internalInvitation.update({
      where: { id: invitationId },
      data: { status: "EXPIRED" },
    });
  },
  findUser(invitationEmail: string) {
    return prisma.user.findUnique({
      where: { email: invitationEmail },
      select: { id: true, role: true, active: true },
    });
  },
};
