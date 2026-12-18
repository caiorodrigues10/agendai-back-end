import { prisma } from "@/libs/prismaClient";

export const getSubscriptionControllerRepository = {
  listPlan() {
    return prisma.plan.findMany({
      where: { active: true },
      select: {
        id: true,
        name: true,
        price: true,
        billingCycle: true,
        hasDashboard: true,
        tierKey: true,
        maxEmployees: true,
        features: true,
        description: true,
      },
      orderBy: { price: "asc" },
    });
  },
  findBarbershop(barbershopId: string) {
    return prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: {
        id: true,
        createdAt: true,
        active: true,
        adminPlanGrant: {
          select: {
            planId: true,
            grantedAt: true,
            revokedAt: true,
            plan: {
              select: {
                name: true,
                price: true,
                billingCycle: true,
                hasDashboard: true,
                tierKey: true,
              },
            },
          },
        },
      },
    });
  },
  findSubscription(barbershopId: string) {
    return prisma.subscription.findUnique({
      where: { barbershopId },
      include: {
        plan: true,
        invoices: { orderBy: { createdAt: "desc" }, take: 5 },
      },
    });
  },
};
