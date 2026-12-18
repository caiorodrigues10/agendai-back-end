import { prisma } from "@/libs/prismaClient";

export const confirmAvatarRepository = {
  updateUserForUpdated(dataUserId: string, dataAvatarUrl: string) {
    return prisma.user.update({
      where: { id: dataUserId },
      data: { avatarUrl: dataAvatarUrl },
      select: { id: true, avatarUrl: true },
    });
  },
};
