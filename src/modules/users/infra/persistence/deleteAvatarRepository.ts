import { prisma } from "@/libs/prismaClient";

export const deleteAvatarRepository = {
  updateUser(userId: string) {
    return prisma.user.update({
      where: { id: userId },
      data: { avatarUrl: null },
    });
  },
};
