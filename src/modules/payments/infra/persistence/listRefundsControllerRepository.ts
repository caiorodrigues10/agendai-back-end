import type { Prisma } from "@prisma/client";
import { prisma } from "@/libs/prismaClient";

export const listRefundsControllerRepository = {
  listRefund({
    where,
    parsedPage,
    parsedLimit,
  }: {
    where: Prisma.RefundWhereInput;
    parsedPage: number;
    parsedLimit: number;
  }) {
    return prisma.refund.findMany({
      where,
      skip: (parsedPage - 1) * parsedLimit,
      take: parsedLimit,
      orderBy: { createdAt: "desc" },
      include: {
        payment: {
          select: {
            id: true,
            transactionAmount: true,
            paymentMethod: true,
            status: true,
          },
        },
        barbershop: { select: { id: true, name: true } },
      },
    });
  },
  countRefund(where: Prisma.RefundWhereInput) {
    return prisma.refund.count({ where });
  },
};
