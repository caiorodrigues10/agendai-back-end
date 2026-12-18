import { prisma } from "@/libs/prismaClient";

export const loginRepository = {
  updateUser(userId: string, CURRENT_TERMS_VERSION: "1.0") {
    return prisma.user.update({
      where: { id: userId },
      data: {
        termsVersion: CURRENT_TERMS_VERSION,
        termsAcceptedAt: new Date(),
      },
    });
  },
};
