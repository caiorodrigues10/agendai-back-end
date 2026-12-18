import { prisma } from "@/libs/prismaClient";

export const reactivateMemberRepository = {
  findUserForTarget(targetId: string) {
    return prisma.user.findUnique({
      where: { id: targetId },
      select: { id: true, role: true, active: true, deletedAt: true, name: true, email: true },
    });
  },
};
