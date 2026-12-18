import { prisma } from "@/libs/prismaClient";

export const resendInvitationRepository = {
  findInternalInvitationForInvitation(invitationId: string) {
    return prisma.internalInvitation.findUnique({
      where: { id: invitationId },
      select: {
        id: true,
        email: true,
        status: true,
        invitedById: true,
        role: true,
        permissions: true,
      },
    });
  },
  updateInternalInvitation(invitationId: string) {
    return prisma.internalInvitation.update({
      where: { id: invitationId },
      data: { status: "REVOKED", revokedAt: new Date() },
    });
  },
  createInternalInvitationForNewInvitation({
    invitationEmail,
    invitationInvitedById,
    invitation,
    tokenHash,
    expiresAt,
  }: {
    invitationEmail: string;
    invitationInvitedById: string;
    invitation: {
      id: string;
      email: string;
      role: import("@prisma/client").$Enums.Role;
      permissions: string[];
      status: import("@prisma/client").$Enums.InvitationStatus;
      invitedById: string;
    };
    tokenHash: string;
    expiresAt: Date;
  }) {
    return prisma.internalInvitation.create({
      data: {
        email: invitationEmail,
        invitedById: invitationInvitedById,
        role: invitation.role,
        permissions: invitation.permissions,
        tokenHash,
        expiresAt,
      },
      select: { id: true, email: true, permissions: true, expiresAt: true },
    });
  },
};
