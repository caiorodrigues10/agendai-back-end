import { prisma } from "@/libs/prismaClient";

export const exportUserDataRepository = {
  findUser(dataUserId: string) {
    return prisma.user.findUnique({
      where: { id: dataUserId },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        cpf: true,
        emailVerified: true,
        createdAt: true,
        updatedAt: true,
        barbershopId: true,
        termsVersion: true,
        termsAcceptedAt: true,
        marketingOptIn: true,
        marketingOptInAt: true,
        lgpdConsentAt: true,
      },
    });
  },
  findBarbershop(userBarbershopId: string) {
    return prisma.barbershop.findUnique({
      where: { id: userBarbershopId },
      select: { id: true, name: true, whatsapp: true, cnpj: true },
    });
  },
  listAppointment(userId: string) {
    return prisma.appointment.findMany({
      where: {
        OR: [{ staffId: userId }],
      },
      select: {
        id: true,
        date: true,
        time: true,
        status: true,
        service: { select: { name: true, price: true } },
        staff: { select: { name: true } },
        client: { select: { name: true, whatsapp: true } },
        createdAt: true,
      },
      orderBy: { date: "desc" },
      take: 2_000,
    });
  },
  listPayment(userBarbershopId: string) {
    return prisma.payment.findMany({
      where: { barbershopId: userBarbershopId },
      select: {
        id: true,
        status: true,
        paymentMethod: true,
        transactionAmount: true,
        currency: true,
        description: true,
        createdAt: true,
        serviceId: true,
      },
      orderBy: { createdAt: "desc" },
      take: 2_000,
    });
  },
  listSubscription(userBarbershopId: string) {
    return prisma.subscription.findMany({
      where: { barbershopId: userBarbershopId },
      select: {
        id: true,
        status: true,
        startDate: true,
        endDate: true,
        cancelDate: true,
        cancelReason: true,
        referralCreditDays: true,
        plan: { select: { name: true, price: true, billingCycle: true } },
        createdAt: true,
      },
      orderBy: { createdAt: "desc" },
    });
  },
  listReferral(userId: string) {
    return prisma.referral.findMany({
      where: {
        OR: [{ referrerUserId: userId }, { refereeUserId: userId }],
      },
      select: {
        id: true,
        status: true,
        rewardDays: true,
        qualifiedAt: true,
        rewardedAt: true,
        referrerUser: { select: { name: true, email: true } },
        refereeUser: { select: { name: true, email: true } },
        referrerBarbershop: { select: { name: true } },
        refereeBarbershop: { select: { name: true } },
        createdAt: true,
      },
      orderBy: { createdAt: "desc" },
    });
  },
  listFeedback(inputUserId: string) {
    return prisma.feedback.findMany({
      where: { userId: inputUserId },
      select: {
        id: true,
        rating: true,
        comment: true,
        createdAt: true,
      },
      orderBy: { createdAt: "desc" },
    });
  },
};
