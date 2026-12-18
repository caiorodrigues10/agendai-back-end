import { prisma } from "@/libs/prismaClient";

export const setupTrialCardRepository = {
  findBarbershop(barbershopId: string) {
    return prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: {
        id: true,
        name: true,
        createdAt: true,
        whatsapp: true,
        adminPlanGrant: { select: { revokedAt: true } },
      },
    });
  },
  findPlan(dataPlanId: string) {
    return prisma.plan.findFirst({
      where: { id: dataPlanId, active: true },
    });
  },
  findUserForOwner(requestingUserId: string) {
    return prisma.user.findUnique({
      where: { id: requestingUserId },
      select: { name: true, email: true, cpf: true },
    });
  },
  findSubscriptionForExisting(barbershopId: string) {
    return prisma.subscription.findUnique({
      where: { barbershopId },
    });
  },
  updateSubscription({
    existingId,
    inputPlanId,
    trialEnd,
    customerId,
  }: {
    existingId: string;
    inputPlanId: string;
    trialEnd: Date;
    customerId: string;
  }) {
    return prisma.subscription.update({
      where: { id: existingId },
      data: {
        planId: inputPlanId,
        status: "TRIALING",
        endDate: trialEnd,
        asaasCustomerId: customerId,
        cancelDate: null,
        cancelReason: null,
      },
      include: { plan: true, invoices: { orderBy: { createdAt: "desc" }, take: 1 } },
    });
  },
  createSubscription({
    barbershopId,
    inputPlanId,
    trialEnd,
    customerId,
  }: {
    barbershopId: string;
    inputPlanId: string;
    trialEnd: Date;
    customerId: string;
  }) {
    return prisma.subscription.create({
      data: {
        barbershopId,
        planId: inputPlanId,
        status: "TRIALING",
        startDate: new Date(),
        endDate: trialEnd,
        asaasCustomerId: customerId,
      },
      include: { plan: true, invoices: { orderBy: { createdAt: "desc" }, take: 1 } },
    });
  },
  updateSubscriptionForSaved({
    subscriptionId,
    encryptedToken,
    last4,
    tokenizedCreditCardBrand,
  }: {
    subscriptionId: string;
    encryptedToken: string;
    last4: string;
    tokenizedCreditCardBrand: string | undefined;
  }) {
    return prisma.subscription.update({
      where: { id: subscriptionId },
      data: {
        asaasCreditCardToken: encryptedToken,
        cardLast4: last4,
        cardBrand: tokenizedCreditCardBrand ?? null,
      },
      include: { plan: true, invoices: { orderBy: { createdAt: "desc" }, take: 1 } },
    });
  },
};
