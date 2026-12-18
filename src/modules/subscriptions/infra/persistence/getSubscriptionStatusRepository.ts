import { prisma } from "@/libs/prismaClient";

export const getSubscriptionStatusRepository = {
  findBarbershop(barbershopId: string) {
    return prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: {
        createdAt: true,
        subscriptions: {
          select: {
            status: true,
            endDate: true,
            cancelDate: true,
            plan: { select: { name: true, price: true } },
          },
          orderBy: { createdAt: "desc" },
          take: 1,
        },
      },
    });
  },
};
