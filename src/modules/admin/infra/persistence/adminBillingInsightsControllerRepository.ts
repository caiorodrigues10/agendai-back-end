import type { Prisma } from "@prisma/client";
import { prisma } from "@/libs/prismaClient";

export const adminBillingInsightsControllerRepository = {
  listInvoiceForStatementRows({
    where,
    take,
    cursor,
  }: {
    where: NonNullable<Prisma.InvoiceFindManyArgs["where"]>;
    take: number;
    cursor: string | undefined | null;
  }) {
    return prisma.invoice.findMany({
      where,
      orderBy: { id: "asc" },
      take,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: {
        id: true,
        createdAt: true,
        dueDate: true,
        paidAt: true,
        status: true,
        amount: true,
        plan: { select: { name: true } },
        subscription: { select: { barbershop: { select: { name: true } } } },
      },
    });
  },
  aggregateAging(where: NonNullable<Prisma.InvoiceAggregateArgs["where"]>) {
    return prisma.invoice.aggregate({ where, _sum: { amount: true }, _count: { _all: true } });
  },
  listCohortSubs(cohortStart: Date) {
    return prisma.subscription.findMany({
      where: { createdAt: { gte: cohortStart } },
      select: { createdAt: true, status: true },
    });
  },
  listPaidEconomics(RETAINED_STATUSES: import("@prisma/client").$Enums.SubscriptionStatus[]) {
    return prisma.subscription.findMany({
      where: { status: { in: RETAINED_STATUSES } },
      select: { plan: { select: { price: true, billingCycle: true } } },
    });
  },
  groupInvoiceForInsights(where: NonNullable<Prisma.InvoiceGroupByArgs["where"]>) {
    return prisma.invoice.groupBy({ by: ["status"], where, _count: { _all: true } });
  },
  aggregatePendingDue30d(forecastHorizon: Date) {
    return prisma.invoice.aggregate({
      where: { status: "PENDING", dueDate: { lte: forecastHorizon } },
      _sum: { amount: true },
      _count: { _all: true },
    });
  },
  countSubscriptionForInsights(canceledSince: Date) {
    return prisma.subscription.count({
      where: {
        status: "CANCELED",
        OR: [
          { cancelDate: { gte: canceledSince } },
          { AND: [{ cancelDate: null }, { updatedAt: { gte: canceledSince } }] },
        ],
      },
    });
  },
};
