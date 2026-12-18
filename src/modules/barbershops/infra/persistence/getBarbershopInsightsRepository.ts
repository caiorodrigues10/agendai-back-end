import { prisma } from "@/libs/prismaClient";

export const getBarbershopInsightsRepository = {
  listQueueItem({ barbershopId, from, to }: { barbershopId: string; from: Date; to: Date }) {
    return prisma.queueItem.findMany({
      where: {
        barbershopId,
        OR: [{ completedAt: { gte: from, lte: to } }, { joinedAt: { gte: from, lte: to } }],
      },
      select: {
        id: true,
        serviceId: true,
        customerName: true,
        whatsapp: true,
        joinedAt: true,
        calledAt: true,
        completedAt: true,
        completedBy: true,
        finalPrice: true,
        status: true,
      },
    });
  },
  listAppointment({ barbershopId, from, to }: { barbershopId: string; from: Date; to: Date }) {
    return prisma.appointment.findMany({
      where: {
        barbershopId,
        OR: [
          { completedAt: { gte: from, lte: to } },
          { AND: [{ completedAt: null }, { date: { gte: from, lte: to } }] },
        ],
      },
      select: {
        status: true,
        staffId: true,
        serviceId: true,
        date: true,
        completedAt: true,
        finalPrice: true,
      },
    });
  },
  listExpense({ barbershopId, from, to }: { barbershopId: string; from: Date; to: Date }) {
    return prisma.expense.findMany({
      where: {
        barbershopId,
        referenceDate: { gte: from, lte: to },
        inventoryReceiptId: null,
      },
      select: { amount: true },
    });
  },
  listFiado(barbershopId: string) {
    return prisma.fiado.findMany({
      where: {
        barbershopId,
        status: { in: ["PENDING", "PARTIAL"] },
      },
      select: {
        originalAmount: true,
        paidAmount: true,
        creditAdjustedAmount: true,
        dueDate: true,
      },
    });
  },
  listUser(barbershopId: string) {
    return prisma.user.findMany({
      where: { barbershopId, active: true },
      select: { id: true, name: true },
    });
  },
  listService(barbershopId: string) {
    return prisma.service.findMany({
      where: { barbershopId },
      select: { id: true, name: true, price: true },
    });
  },
};
