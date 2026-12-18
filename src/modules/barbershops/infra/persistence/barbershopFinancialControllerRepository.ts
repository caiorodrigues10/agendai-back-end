import type { Prisma } from "@prisma/client";
import { prisma } from "@/libs/prismaClient";

export const barbershopFinancialControllerRepository = {
  aggregateExpenseTotals(operationalExpenseWhere: {
    referenceDate?: { gte?: Date | undefined; lte?: Date | undefined } | undefined;
    barbershopId: string;
    inventoryReceiptId: null;
  }) {
    return prisma.expense.aggregate({
      where: operationalExpenseWhere,
      _sum: { amount: true },
      _count: { _all: true },
    });
  },
  aggregatePaidExpenseTotals(operationalExpenseWhere: {
    referenceDate?: { gte?: Date | undefined; lte?: Date | undefined } | undefined;
    barbershopId: string;
    inventoryReceiptId: null;
  }) {
    return prisma.expense.aggregate({
      where: { ...operationalExpenseWhere, paidAt: { not: null } },
      _sum: { amount: true },
    });
  },
  aggregateStockExpenseTotals(stockExpenseWhere: {
    referenceDate?: { gte?: Date | undefined; lte?: Date | undefined } | undefined;
    barbershopId: string;
    inventoryReceiptId: { not: null };
  }) {
    return prisma.expense.aggregate({ where: stockExpenseWhere, _sum: { amount: true } });
  },
  groupExpenseForSummary(operationalExpenseWhere: {
    referenceDate?: { gte?: Date | undefined; lte?: Date | undefined } | undefined;
    barbershopId: string;
    inventoryReceiptId: null;
  }) {
    return prisma.expense.groupBy({
      by: ["type"],
      where: operationalExpenseWhere,
      _sum: { amount: true },
      _count: { _all: true },
    });
  },
  aggregateClientPackageForSummary(where: NonNullable<Prisma.ClientPackageAggregateArgs["where"]>) {
    return prisma.clientPackage.aggregate({
      where,
      _count: { id: true },
      _sum: { pricePaid: true },
    });
  },
  listExpense({
    where,
    skip,
    take,
  }: {
    where: {
      referenceDate?: { gte?: Date | undefined; lte?: Date | undefined } | undefined;
      barbershopId: string;
    };
    skip: number;
    take: number;
  }) {
    return prisma.expense.findMany({
      where,
      skip,
      take,
      orderBy: { referenceDate: "desc" },
      include: { category: { select: { name: true } } },
    });
  },
  countExpense(where: {
    referenceDate?: { gte?: Date | undefined; lte?: Date | undefined } | undefined;
    barbershopId: string;
  }) {
    return prisma.expense.count({ where });
  },
  listFiado({ where, skip, take }: { where: Prisma.FiadoWhereInput; skip: number; take: number }) {
    return prisma.fiado.findMany({
      where,
      skip,
      take,
      orderBy: { createdAt: "desc" },
      include: { payments: { orderBy: { createdAt: "asc" } } },
    });
  },
  countTotal(where: Prisma.FiadoWhereInput) {
    return prisma.fiado.count({ where });
  },
  countOverdue(barbershopId: string, now: Date) {
    return prisma.fiado.count({
      where: {
        barbershopId,
        status: { in: ["PENDING", "PARTIAL"] },
        dueDate: { lt: now },
      },
    });
  },
};
