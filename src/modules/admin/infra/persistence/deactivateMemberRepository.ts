import { prisma } from "@/libs/prismaClient";

export const deactivateMemberRepository = {
  findUserForTarget(targetId: string) {
    return prisma.user.findUnique({
      where: { id: targetId },
      select: { id: true, role: true, active: true, name: true, email: true },
    });
  },
  countUserForActiveAdminCount() {
    return prisma.user.count({
      where: { role: "MASTER_ADMIN", active: true, deletedAt: null },
    });
  },
};
