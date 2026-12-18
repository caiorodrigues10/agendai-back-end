import { prisma } from "@/libs/prismaClient";

export const subscribeRepository = {
  findBarbershop(dataBarbershopId: string) {
    return prisma.barbershop.findUnique({
      where: { id: dataBarbershopId },
      select: { id: true, name: true, active: true, createdAt: true },
    });
  },
  findPlan(dataPlanId: string) {
    return prisma.plan.findUnique({
      where: { id: dataPlanId },
      select: {
        id: true,
        name: true,
        price: true,
        active: true,
        description: true,
        abacateProductId: true,
        billingCycle: true,
      },
    });
  },
  requireSubscriptionForFull(subscriptionId: string) {
    return prisma.subscription.findUniqueOrThrow({
      where: { id: subscriptionId },
      include: { plan: true, invoices: { orderBy: { createdAt: "desc" }, take: 1 } },
    });
  },
  markPastDue(subscriptionId: string) {
    return prisma.subscription.update({
      where: { id: subscriptionId },
      data: { status: "PAST_DUE" },
    });
  },

  updatePlanForCreateAbacatePaymentLink(planId: string, productId: string) {
    return prisma.plan.update({
      where: { id: planId },
      data: { abacateProductId: productId },
    });
  },
};
