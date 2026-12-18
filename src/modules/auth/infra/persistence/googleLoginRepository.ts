import { prisma } from "@/libs/prismaClient";

export const googleLoginRepository = {
  updateUser(userId: string, needsUpdate: Record<string, unknown>) {
    return prisma.user.update({
      where: { id: userId },
      data: needsUpdate,
    });
  },
};
