import type { Prisma } from "@prisma/client";
import { prisma } from "@/libs/prismaClient";

export const listSubscriptionsControllerRepository = {
  listSubscription({
    where,
    skip,
    take,
  }: {
    where: Prisma.SubscriptionWhereInput;
    skip: number;
    take: number;
  }) {
    return prisma.subscription.findMany({
      where,
      skip,
      take,
      orderBy: { createdAt: "desc" },
      include: {
        plan: { select: { name: true, price: true, billingCycle: true } },
        barbershop: { select: { id: true, name: true, whatsapp: true, createdAt: true } },
        invoices: { orderBy: { createdAt: "desc" }, take: 1 },
      },
    });
  },
  countSubscription(where: Prisma.SubscriptionWhereInput) {
    return prisma.subscription.count({ where });
  },
};
