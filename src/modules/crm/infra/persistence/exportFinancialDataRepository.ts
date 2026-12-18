import { prisma } from "@/libs/prismaClient";

export const exportFinancialDataRepository = {
  listCrmFinancialEvent({
    barbershopId,
    from,
    to,
  }: {
    barbershopId: string;
    from: Date;
    to: Date;
  }) {
    return prisma.crmFinancialEvent.findMany({
      where: { barbershopId, createdAt: { gte: from, lte: to } },
      include: { client: true },
    });
  },
  listFiado({ barbershopId, from, to }: { barbershopId: string; from: Date; to: Date }) {
    return prisma.fiado.findMany({
      where: { barbershopId, createdAt: { gte: from, lte: to } },
      include: { client: true },
    });
  },
  listCommissionEntry({ barbershopId, from, to }: { barbershopId: string; from: Date; to: Date }) {
    return prisma.commissionEntry.findMany({
      where: { barbershopId, createdAt: { gte: from, lte: to } },
      include: { professional: true },
    });
  },
  listExpense({ barbershopId, from, to }: { barbershopId: string; from: Date; to: Date }) {
    return prisma.expense.findMany({
      where: { barbershopId, createdAt: { gte: from, lte: to } },
      include: { category: true },
    });
  },
  listClientPackage({ barbershopId, from, to }: { barbershopId: string; from: Date; to: Date }) {
    return prisma.clientPackage.findMany({
      where: { barbershopId, createdAt: { gte: from, lte: to } },
      include: { client: true, package: true },
    });
  },
};
