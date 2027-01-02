import { prisma } from "@/libs/prismaClient";

export const listPublicStaffRepository = {
  listUser(barbershopId: string) {
    return prisma.user.findMany({
      where: {
        barbershopId,
        active: true,
        role: { in: ["OWNER", "EMPLOYEE"] },
      },
      select: { id: true, name: true, avatarUrl: true, serviceAreas: true, role: true },
      orderBy: [{ staffOrder: "asc" }, { createdAt: "asc" }],
    });
  },
};
