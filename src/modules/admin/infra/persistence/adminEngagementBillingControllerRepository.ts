import type { Prisma } from "@prisma/client";
import { prisma } from "@/libs/prismaClient";

export const adminEngagementBillingControllerRepository = {
  countRegistered() {
    return prisma.barbershop.count();
  },
  countMatching(where: Prisma.BarbershopWhereInput) {
    return prisma.barbershop.count({ where });
  },
  groupSubscriptionForSummary() {
    return prisma.subscription.groupBy({ by: ["status"], _count: { _all: true } });
  },
  countSubscriptionForSummary() {
    return prisma.subscription.count({
      where: { status: "ACTIVE", invoices: { some: { status: "PAID" } } },
    });
  },
  aggregatePaid30d(now: Date) {
    return prisma.invoice.aggregate({
      where: {
        status: "PAID",
        paidAt: { gte: new Date(now.getTime() - 30 * 86_400_000), lte: now },
      },
      _sum: { amount: true },
    });
  },
  aggregateOverdue(now: Date) {
    return prisma.invoice.aggregate({
      where: { OR: [{ status: "OVERDUE" }, { status: "PENDING", dueDate: { lt: now } }] },
      _sum: { amount: true },
    });
  },
  listBarbershopForSummary({
    where,
    orderBy,
    take,
    cursor,
  }: {
    where: NonNullable<Prisma.BarbershopFindManyArgs["where"]>;
    orderBy: NonNullable<Prisma.BarbershopFindManyArgs["orderBy"]>;
    take: number;
    cursor: string | undefined | null;
  }) {
    return prisma.barbershop.findMany({
      where,
      orderBy,
      take,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: {
        id: true,
        name: true,
        active: true,
        createdAt: true,
        subscriptions: {
          take: 1,
          select: {
            id: true,
            status: true,
            endDate: true,
            plan: { select: { name: true, billingCycle: true } },
          },
        },
      },
    });
  },
  groupPaidGroups(subscriptionIds: string[]) {
    return prisma.invoice.groupBy({
      by: ["subscriptionId", "planId"],
      where: { subscriptionId: { in: subscriptionIds }, status: "PAID" },
      _count: { _all: true },
      _sum: { amount: true },
      _max: { paidAt: true },
    });
  },
  groupOverdueGroups(subscriptionIds: string[], now: Date) {
    return prisma.invoice.groupBy({
      by: ["subscriptionId"],
      where: {
        subscriptionId: { in: subscriptionIds },
        OR: [{ status: "OVERDUE" }, { status: "PENDING", dueDate: { lt: now } }],
      },
      _sum: { amount: true },
    });
  },
  groupNextDueGroups(subscriptionIds: string[], now: Date) {
    return prisma.invoice.groupBy({
      by: ["subscriptionId"],
      where: { subscriptionId: { in: subscriptionIds }, status: "PENDING", dueDate: { gte: now } },
      _min: { dueDate: true },
    });
  },
  listPlanForSummary(cycleIds: string[]) {
    return prisma.plan.findMany({
      where: { id: { in: cycleIds } },
      select: { id: true, billingCycle: true },
    });
  },
};
