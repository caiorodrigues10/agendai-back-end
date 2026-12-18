import { prisma } from "@/libs/prismaClient";

export const subscriptionEconomicsControllerRepository = {
  listPlan() {
    return prisma.plan.findMany({
      where: { active: true },
      select: {
        id: true,
        name: true,
        price: true,
        billingCycle: true,
        tierKey: true,
        hasDashboard: true,
      },
    });
  },
  listSubscription() {
    return prisma.subscription.findMany({
      where: { status: { in: ["ACTIVE", "TRIALING"] } },
      select: { planId: true, status: true, startDate: true },
    });
  },
};
