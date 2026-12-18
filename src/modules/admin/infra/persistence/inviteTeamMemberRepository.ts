import type { Prisma } from "@prisma/client";
import { prisma } from "@/libs/prismaClient";

export const inviteTeamMemberRepository = {
  findUser(email: string) {
    return prisma.user.findUnique({
      where: { email: email.toLowerCase() },
      select: { id: true, role: true, active: true },
    });
  },
  updateAllInternalInvitation(email: string) {
    return prisma.internalInvitation.updateMany({
      where: { email: email.toLowerCase(), status: "PENDING" },
      data: { status: "REVOKED", revokedAt: new Date() },
    });
  },
  createInternalInvitationForInvitation(
    data: NonNullable<Prisma.InternalInvitationCreateArgs["data"]>
  ) {
    return prisma.internalInvitation.create({
      data,
      select: { id: true, email: true, permissions: true, expiresAt: true, createdAt: true },
    });
  },
  findUserForInviter(invitedById: string) {
    return prisma.user.findUnique({
      where: { id: invitedById },
      select: { name: true },
    });
  },
};
