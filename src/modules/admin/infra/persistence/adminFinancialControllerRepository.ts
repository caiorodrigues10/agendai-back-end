import type { Prisma } from "@prisma/client";
import { prisma } from "@/libs/prismaClient";

export const adminFinancialControllerRepository = {
  listExpenseForSummary(
    expenseWhere:
      | {
          referenceDate?: { lte?: Date | undefined; gte?: Date | undefined } | undefined;
          barbershopId: string;
        }
      | {
          referenceDate?: { lte?: Date | undefined; gte?: Date | undefined } | undefined;
          barbershopId?: undefined;
        }
  ) {
    return prisma.expense.findMany({
      where: expenseWhere,
      select: {
        amount: true,
        paidAt: true,
        type: true,
        barbershopId: true,
        inventoryReceiptId: true,
      },
    });
  },
  listFiadoForSummary(shopFilter: { barbershopId: string } | { barbershopId?: undefined }) {
    return prisma.fiado.findMany({
      where: {
        ...shopFilter,
        status: { in: ["PENDING", "PARTIAL"] },
      },
      select: {
        originalAmount: true,
        paidAmount: true,
        creditAdjustedAmount: true,
        dueDate: true,
        barbershopId: true,
      },
    });
  },
  countFiadoForSummary(shopFilter: { barbershopId: string } | { barbershopId?: undefined }) {
    return prisma.fiado.count({
      where: {
        ...shopFilter,
        status: { in: ["PENDING", "PARTIAL"] },
        dueDate: { lt: new Date() },
      },
    });
  },
  listBarbershop(skip: number, take: number) {
    return prisma.barbershop.findMany({
      where: { active: true },
      skip,
      take,
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        name: true,
        whatsapp: true,
        active: true,
        approvalStatus: true,
        createdAt: true,
        _count: {
          select: {
            expenses: true,
            fiados: true,
          },
        },
      },
    });
  },
  countBarbershop() {
    return prisma.barbershop.count({ where: { active: true } });
  },
  groupExpenseForByBarbershop(ids: string[]) {
    return prisma.expense.groupBy({
      by: ["barbershopId"],
      where: { barbershopId: { in: ids }, inventoryReceiptId: null },
      _sum: { amount: true },
      _count: { _all: true },
    });
  },
  listFiadoForByBarbershop(ids: string[]) {
    return prisma.fiado.findMany({
      where: { barbershopId: { in: ids }, status: { in: ["PENDING", "PARTIAL"] } },
      select: {
        barbershopId: true,
        originalAmount: true,
        paidAmount: true,
        creditAdjustedAmount: true,
        dueDate: true,
      },
    });
  },
  findBarbershop(barbershopId: string) {
    return prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: {
        id: true,
        name: true,
        whatsapp: true,
        active: true,
        approvalStatus: true,
        createdAt: true,
        subscriptions: {
          orderBy: { createdAt: "desc" },
          take: 1,
          select: {
            status: true,
            endDate: true,
            plan: { select: { name: true, price: true } },
          },
        },
      },
    });
  },
  listExpenseForBarbershopDetail(where: NonNullable<Prisma.ExpenseFindManyArgs["where"]>) {
    return prisma.expense.findMany({
      where,
      include: { category: { select: { name: true } } },
      orderBy: { referenceDate: "desc" },
      take: 50,
    });
  },
  listFiadoForBarbershopDetail(barbershopId: string) {
    return prisma.fiado.findMany({
      where: {
        barbershopId,
        status: { in: ["PENDING", "PARTIAL"] },
      },
      include: {
        payments: { orderBy: { createdAt: "asc" } },
      },
      orderBy: { createdAt: "desc" },
      take: 50,
    });
  },
  countFiadoForBarbershopDetail(barbershopId: string) {
    return prisma.fiado.count({
      where: {
        barbershopId,
        status: { in: ["PENDING", "PARTIAL"] },
        dueDate: { lt: new Date() },
      },
    });
  },
  listInvoiceForBarbershopDetail(barbershopId: string) {
    return prisma.invoice.findMany({
      where: { subscription: { barbershopId } },
      orderBy: { createdAt: "desc" },
      take: 20,
      select: {
        id: true,
        amount: true,
        status: true,
        dueDate: true,
        paidAt: true,
        createdAt: true,
        plan: { select: { name: true } },
      },
    });
  },
  groupInvoiceForBarbershopDetail(barbershopId: string) {
    return prisma.invoice.groupBy({
      by: ["status"],
      where: { subscription: { barbershopId } },
      _count: { _all: true },
      _sum: { amount: true },
    });
  },
  aggregatePaymentForBarbershopDetail(where: NonNullable<Prisma.PaymentAggregateArgs["where"]>) {
    return prisma.payment.aggregate({
      where,
      _count: { _all: true },
      _sum: { transactionAmount: true },
    });
  },
  aggregateRefundForBarbershopDetail(where: NonNullable<Prisma.RefundAggregateArgs["where"]>) {
    return prisma.refund.aggregate({ where, _count: { _all: true }, _sum: { amount: true } });
  },
  aggregateTotalExpensesMonth(startOfMonth: Date) {
    return prisma.expense.aggregate({
      where: {
        referenceDate: { gte: startOfMonth },
        inventoryReceiptId: null,
      },
      _sum: { amount: true },
    });
  },
  aggregateTotalExpensesAll() {
    return prisma.expense.aggregate({
      where: { inventoryReceiptId: null },
      _sum: { amount: true },
      _count: { id: true },
    });
  },
  listFiadoForOverview() {
    return prisma.fiado.findMany({
      where: { status: { in: ["PENDING", "PARTIAL"] } },
      select: { originalAmount: true, paidAmount: true, creditAdjustedAmount: true },
    });
  },
  countFiadoForOverview(now: Date) {
    return prisma.fiado.count({
      where: {
        status: { in: ["PENDING", "PARTIAL"] },
        dueDate: { lt: now },
      },
    });
  },
  groupFiadoForOverview() {
    return prisma.fiado.groupBy({
      by: ["barbershopId"],
      where: { status: { in: ["PENDING", "PARTIAL"] } },
      _count: { id: true },
    });
  },
};
