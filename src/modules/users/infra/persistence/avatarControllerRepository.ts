import { prisma } from "@/libs/prismaClient";

export const avatarControllerRepository = {
  findUserForUploadDirect(userId: string) {
    return prisma.user.findUnique({ where: { id: userId }, select: { avatarUrl: true } });
  },
  updateUserForUploadDirect(userId: string, uploadedPublicUrl: string) {
    return prisma.user.update({
      where: { id: userId },
      data: { avatarUrl: uploadedPublicUrl },
      select: { id: true, avatarUrl: true },
    });
  },
};
