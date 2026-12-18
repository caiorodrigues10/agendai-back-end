import { prisma } from "@/libs/prismaClient";

export const chargeTrialEndedSubscriptionsRepository = {
  listSubscriptionForDue(now: Date) {
    return prisma.subscription.findMany({
      where: {
        status: "TRIALING",
        asaasCreditCardToken: { not: null },
        asaasCustomerId: { not: null },
        OR: [{ endDate: { lte: now } }, { endDate: null }],
      },
      include: {
        plan: true,
        barbershop: {
          select: {
            id: true,
            name: true,
            createdAt: true,
            adminPlanGrant: { select: { revokedAt: true } },
          },
        },
      },
      take: 50,
    });
  },
  findInvoice(subId: string, now: Date) {
    return prisma.invoice.findFirst({
      where: {
        subscriptionId: subId,
        status: { in: ["PENDING", "PAID"] },
        createdAt: { gte: new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000) },
      },
      orderBy: { createdAt: "desc" },
    });
  },
  createInvoice({
    subId,
    subPlanPrice,
    dueDate,
  }: {
    subId: string;
    subPlanPrice: number;
    dueDate: Date;
  }) {
    return prisma.invoice.create({
      data: {
        subscriptionId: subId,
        amount: subPlanPrice,
        dueDate,
        status: "PENDING",
        paymentMethod: "credit_card",
      },
    });
  },
  updateSubscription(subId: string) {
    return prisma.subscription.update({
      where: { id: subId },
      data: { status: "PAST_DUE" },
    });
  },
};
