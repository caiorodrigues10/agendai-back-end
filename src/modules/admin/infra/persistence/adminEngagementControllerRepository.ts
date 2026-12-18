import { prisma } from "@/libs/prismaClient";

export const adminEngagementControllerRepository = {
  countShopsTotal(shopWhere: { active: boolean }) {
    return prisma.barbershop.count({ where: shopWhere });
  },
  countShopsOnboarded(shopWhere: { active: boolean }) {
    return prisma.barbershop.count({
      where: { ...shopWhere, onboardingCompletedAt: { not: null } },
    });
  },
  groupServiceForSummary() {
    return prisma.service.groupBy({ by: ["barbershopId"] });
  },
  groupProductForSummary() {
    return prisma.product.groupBy({ by: ["barbershopId"], where: { active: true } });
  },
  groupAppointmentsAll() {
    return prisma.appointment.groupBy({ by: ["barbershopId"] });
  },
  groupAppointments30d(since30d: Date) {
    return prisma.appointment.groupBy({
      by: ["barbershopId"],
      where: { createdAt: { gte: since30d } },
    });
  },
  groupAppointments7d(since7d: Date) {
    return prisma.appointment.groupBy({
      by: ["barbershopId"],
      where: { createdAt: { gte: since7d } },
    });
  },
  groupQueue30d(since30d: Date) {
    return prisma.queueItem.groupBy({
      by: ["barbershopId"],
      where: { joinedAt: { gte: since30d } },
    });
  },
  groupQueue7d(since7d: Date) {
    return prisma.queueItem.groupBy({
      by: ["barbershopId"],
      where: { joinedAt: { gte: since7d } },
    });
  },
  groupRetailSaleForSummary(since30d: Date) {
    return prisma.retailSale.groupBy({
      by: ["barbershopId"],
      where: { soldAt: { gte: since30d } },
    });
  },
  groupFiadoForSummary(since30d: Date) {
    return prisma.fiado.groupBy({
      by: ["barbershopId"],
      where: { createdAt: { gte: since30d } },
    });
  },
  listTicketForSummary(since30d: Date) {
    return prisma.ticket.findMany({
      where: {
        OR: [{ createdAt: { gte: since30d } }, { resolvedAt: { gte: since30d } }],
      },
      select: { id: true, createdAt: true, resolvedAt: true },
    });
  },
  groupTicketCommentForSummary(since30d: Date) {
    return prisma.ticketComment.groupBy({
      by: ["ticketId"],
      where: { createdAt: { gte: since30d } },
      _min: { createdAt: true },
    });
  },
  countOpenBacklog(OPEN_TICKET_STATUSES: import("@prisma/client").$Enums.TicketStatus[]) {
    return prisma.ticket.count({ where: { status: { in: OPEN_TICKET_STATUSES } } });
  },
  countOpenOver24h(
    OPEN_TICKET_STATUSES: import("@prisma/client").$Enums.TicketStatus[],
    overdue24h: Date
  ) {
    return prisma.ticket.count({
      where: { status: { in: OPEN_TICKET_STATUSES }, createdAt: { lt: overdue24h } },
    });
  },
  listLateSubs(RISK_SUBSCRIPTION_STATUSES: import("@prisma/client").$Enums.SubscriptionStatus[]) {
    return prisma.subscription.findMany({
      where: { status: { in: RISK_SUBSCRIPTION_STATUSES } },
      select: { barbershopId: true },
    });
  },
  listTrialEnding(trialEndsAt: Date) {
    return prisma.subscription.findMany({
      where: { status: "TRIALING", endDate: { not: null, lte: trialEndsAt } },
      select: { barbershopId: true },
    });
  },
  listBarbershopForSummary(shopWhere: { active: boolean }) {
    return prisma.barbershop.findMany({
      where: shopWhere,
      select: { id: true, name: true, createdAt: true },
    });
  },
};
