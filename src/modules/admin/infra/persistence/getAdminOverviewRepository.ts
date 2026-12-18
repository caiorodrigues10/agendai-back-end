import { prisma } from "@/libs/prismaClient";

export const getAdminOverviewRepository = {
  listPlanForBuildOverview() {
    return prisma.plan.findMany({
      select: { id: true, name: true, price: true, billingCycle: true },
    });
  },
  groupSubStatus() {
    return prisma.subscription.groupBy({ by: ["status"], _count: { _all: true } });
  },
  groupSubByPlan() {
    return prisma.subscription.groupBy({ by: ["planId", "status"], _count: { _all: true } });
  },
  countTrialingExpiring3d(now: Date, in3d: Date) {
    return prisma.subscription.count({
      where: { status: "TRIALING", endDate: { gte: now, lte: in3d } },
    });
  },
  countTrialingExpiring7d(now: Date, in7d: Date) {
    return prisma.subscription.count({
      where: { status: "TRIALING", endDate: { gte: now, lte: in7d } },
    });
  },
  aggregatePeriodRevenue(from: Date, to: Date) {
    return prisma.invoice.aggregate({
      where: { status: "PAID", paidAt: { gte: from, lt: to } },
      _sum: { amount: true },
      _count: { _all: true },
    });
  },
  aggregatePrevRevenue(prevFrom: Date, prevTo: Date) {
    return prisma.invoice.aggregate({
      where: { status: "PAID", paidAt: { gte: prevFrom, lt: prevTo } },
      _sum: { amount: true },
    });
  },
  groupInvoiceForBuildOverview(from: Date, to: Date) {
    return prisma.invoice.groupBy({
      by: ["planId"],
      where: { status: "PAID", paidAt: { gte: from, lt: to } },
      _sum: { amount: true },
      _count: { _all: true },
    });
  },
  countNewInPeriod(from: Date, to: Date) {
    return prisma.subscription.count({ where: { createdAt: { gte: from, lt: to } } });
  },
  countNewInPrevPeriod(prevFrom: Date, prevTo: Date) {
    return prisma.subscription.count({ where: { createdAt: { gte: prevFrom, lt: prevTo } } });
  },
  groupCanceledByPlan(from: Date, to: Date) {
    return prisma.subscription.groupBy({
      by: ["planId"],
      where: { status: "CANCELED", cancelDate: { gte: from, lt: to } },
      _count: { _all: true },
    });
  },
  countTrialStarted(from: Date, to: Date) {
    return prisma.subscription.count({ where: { createdAt: { gte: from, lt: to } } });
  },
  countTrialPaid(from: Date, to: Date) {
    return prisma.subscription.count({
      where: {
        createdAt: { gte: from, lt: to },
        status: "ACTIVE",
        invoices: { some: { status: "PAID" } },
      },
    });
  },
  countNewShops(from: Date, to: Date) {
    return prisma.barbershop.count({ where: { createdAt: { gte: from, lt: to } } });
  },
  countNewShopsPrev(prevFrom: Date, prevTo: Date) {
    return prisma.barbershop.count({ where: { createdAt: { gte: prevFrom, lt: prevTo } } });
  },
  countActiveShops() {
    return prisma.barbershop.count({ where: { active: true } });
  },
  countPendingApprovals() {
    return prisma.barbershop.count({ where: { approvalStatus: "PENDING" } });
  },
  countInactiveShops14d(in14d: Date) {
    return prisma.barbershop.count({
      where: {
        active: true,
        approvalStatus: "APPROVED",
        appointments: { none: { createdAt: { gte: in14d } } },
        queue: { none: { joinedAt: { gte: in14d } } },
      },
    });
  },
  countAppointmentsCreated(from: Date, to: Date) {
    return prisma.appointment.count({ where: { createdAt: { gte: from, lt: to } } });
  },
  countCompletedAppointments(from: Date, to: Date) {
    return prisma.appointment.count({
      where: { status: "COMPLETED", completedAt: { gte: from, lt: to } },
    });
  },
  aggregatePaymentForBuildOverview(from: Date, to: Date) {
    return prisma.payment.aggregate({
      where: {
        status: "approved",
        createdAt: { gte: from, lt: to },
        OR: [
          { serviceId: { not: null } },
          { appointmentId: { not: null } },
          { queueItemId: { not: null } },
        ],
      },
      _sum: { transactionAmount: true },
    });
  },
  countSalonClientForBuildOverview(from: Date, to: Date) {
    return prisma.salonClient.count({ where: { createdAt: { gte: from, lt: to } } });
  },
  countWhatsappSent(from: Date, to: Date) {
    return prisma.notificationDelivery.count({
      where: {
        channel: "WHATSAPP",
        status: { in: ["SENT", "DELIVERED", "READ"] },
        sentAt: { gte: from, lt: to },
      },
    });
  },
  countWhatsappDelivered(from: Date, to: Date) {
    return prisma.notificationDelivery.count({
      where: {
        channel: "WHATSAPP",
        status: { in: ["DELIVERED", "READ"] },
        sentAt: { gte: from, lt: to },
      },
    });
  },
  countEmailSent(from: Date, to: Date) {
    return prisma.notificationDelivery.count({
      where: {
        channel: "EMAIL",
        status: { in: ["SENT", "DELIVERED", "READ"] },
        sentAt: { gte: from, lt: to },
      },
    });
  },
  aggregateClientReviewForBuildOverview(from: Date, to: Date) {
    return prisma.clientReview.aggregate({
      where: { createdAt: { gte: from, lt: to } },
      _avg: { rating: true },
      _count: { _all: true },
    });
  },
  countErrors5xx24h(in24h: Date) {
    return prisma.errorLog.count({
      where: { statusCode: { gte: 500 }, createdAt: { gte: in24h } },
    });
  },
  countErrors5xxLastHour(in1h: Date) {
    return prisma.errorLog.count({ where: { statusCode: { gte: 500 }, createdAt: { gte: in1h } } });
  },
  countCronRunForBuildOverview(in24h: Date) {
    return prisma.cronRun.count({ where: { status: "FAILED", startedAt: { gte: in24h } } });
  },
  countNotificationOutboxForBuildOverview(in10min: Date, in15min: Date) {
    return prisma.notificationOutbox.count({
      where: {
        OR: [
          { status: "FAILED" },
          { status: "PUBLISHING", lockedAt: { lt: in10min } },
          { status: "PENDING", nextAttemptAt: { lt: in15min } },
        ],
      },
    });
  },
  countWhatsappFailed24h(in24h: Date) {
    return prisma.notificationDelivery.count({
      where: {
        channel: "WHATSAPP",
        status: { in: ["FAILED", "BOUNCED"] },
        createdAt: { gte: in24h },
      },
    });
  },
  countEmailFailed24h(in24h: Date) {
    return prisma.notificationDelivery.count({
      where: {
        channel: "EMAIL",
        status: { in: ["FAILED", "BOUNCED"] },
        createdAt: { gte: in24h },
      },
    });
  },
  countInvoiceForBuildOverview(now: Date) {
    return prisma.invoice.count({ where: { status: "OVERDUE", dueDate: { lt: now } } });
  },
  countTicketForBuildOverview(in48h: Date) {
    return prisma.ticket.count({
      where: {
        status: { in: ["OPEN", "IN_PROGRESS", "WAITING_SHOP"] },
        createdAt: { lt: in48h },
      },
    });
  },
  countFunnelOnboarding(from: Date, to: Date) {
    return prisma.barbershop.count({ where: { onboardingCompletedAt: { gte: from, lt: to } } });
  },
  countFunnelWithAppointment(to: Date) {
    return prisma.barbershop.count({
      where: { createdAt: { lt: to }, appointments: { some: { createdAt: { lt: to } } } },
    });
  },
  countFunnelPaid(to: Date) {
    return prisma.subscription.count({
      where: {
        createdAt: { lt: to },
        invoices: { some: { status: "PAID", createdAt: { lt: to } } },
      },
    });
  },
};
