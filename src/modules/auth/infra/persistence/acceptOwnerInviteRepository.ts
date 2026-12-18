import { prisma } from "@/libs/prismaClient";

export const acceptOwnerInviteRepository = {
  findOwnerInviteForInvite(tokenHash: string) {
    return prisma.ownerInvite.findUnique({ where: { tokenHash } });
  },
  createAuditLog({
    ownerId,
    inviteId,
    inviteBarbershopId,
  }: {
    ownerId: string;
    inviteId: string;
    inviteBarbershopId: string;
  }) {
    return prisma.auditLog.create({
      data: {
        userId: ownerId,
        action: "OWNER_INVITE_ACCEPT",
        resource: "OwnerInvite",
        resourceId: inviteId,
        details: JSON.stringify({ barbershopId: inviteBarbershopId }),
        barbershopId: inviteBarbershopId,
      },
    });
  },
};
