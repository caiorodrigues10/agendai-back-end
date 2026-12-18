import { prisma } from "@/libs/prismaClient";

export const adminBillingControllerRepository = {
  aggregatePaidMonth(monthStart: Date, now: Date) {
    return prisma.invoice.aggregate({
      where: { status: "PAID", paidAt: { gte: monthStart, lte: now } },
      _sum: { amount: true },
      _count: { _all: true },
    });
  },
  aggregatePaidPrevMonth(prevMonthStart: Date, monthStart: Date) {
    return prisma.invoice.aggregate({
      where: { status: "PAID", paidAt: { gte: prevMonthStart, lt: monthStart } },
      _sum: { amount: true },
    });
  },
  aggregatePaidYear(yearStart: Date, now: Date) {
    return prisma.invoice.aggregate({
      where: { status: "PAID", paidAt: { gte: yearStart, lte: now } },
      _sum: { amount: true },
    });
  },
  aggregatePending() {
    return prisma.invoice.aggregate({
      where: { status: "PENDING" },
      _sum: { amount: true },
      _count: { _all: true },
    });
  },
  aggregateOverdue() {
    return prisma.invoice.aggregate({
      where: { status: "OVERDUE" },
      _sum: { amount: true },
      _count: { _all: true },
    });
  },
  aggregateDueNext7d(now: Date, in7d: Date) {
    return prisma.invoice.aggregate({
      where: { status: "PENDING", dueDate: { gte: now, lte: in7d } },
      _sum: { amount: true },
      _count: { _all: true },
    });
  },
  groupSubscriptionForSummary() {
    return prisma.subscription.groupBy({
      by: ["planId"],
      where: { status: { in: ["ACTIVE", "PAST_DUE"] } },
      _count: { _all: true },
    });
  },
  listPlanForSummary() {
    return prisma.plan.findMany({
      select: { id: true, name: true, price: true, billingCycle: true, active: true },
    });
  },
  listEndingSubs(now: Date, in7d: Date) {
    return prisma.subscription.findMany({
      where: {
        status: { in: ["ACTIVE", "TRIALING"] },
        endDate: { gte: now, lte: in7d },
      },
      select: { status: true, plan: { select: { price: true, billingCycle: true } } },
    });
  },
  listCanceled30d(since30d: Date) {
    return prisma.subscription.findMany({
      where: { status: "CANCELED", cancelDate: { gte: since30d } },
      select: { status: true, plan: { select: { price: true, billingCycle: true } } },
    });
  },
  listPastDueSubs() {
    return prisma.subscription.findMany({
      where: { status: "PAST_DUE" },
      select: { status: true, plan: { select: { price: true, billingCycle: true } } },
    });
  },
  groupInvoiceForSummary(since90d: Date) {
    return prisma.invoice.groupBy({
      by: ["status"],
      where: { createdAt: { gte: since90d } },
      _count: { _all: true },
    });
  },
};
