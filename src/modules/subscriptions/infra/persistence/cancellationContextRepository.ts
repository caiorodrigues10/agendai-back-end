import { prisma } from "@/libs/prismaClient";

export const cancellationContextRepository = {
  findBarbershop(barbershopId: string) {
    return prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: { id: true, createdAt: true },
    });
  },
  findSubscription(barbershopId: string) {
    return prisma.subscription.findUnique({
      where: { barbershopId },
      include: {
        plan: {
          select: {
            id: true,
            name: true,
            price: true,
            billingCycle: true,
            tierKey: true,
            hasDashboard: true,
          },
        },
      },
    });
  },
  countAppointmentsTotal(barbershopId: string) {
    return prisma.appointment.count({ where: { barbershopId } });
  },
  countAppointmentsCompleted(barbershopId: string) {
    return prisma.appointment.count({
      where: { barbershopId, status: "COMPLETED" },
    });
  },
  countQueueItem(barbershopId: string) {
    return prisma.queueItem.count({
      where: { barbershopId, status: "COMPLETED" },
    });
  },
  countFeedPost(barbershopId: string) {
    return prisma.feedPost.count({
      where: { barbershopId, status: "PUBLISHED" },
    });
  },
  listQueueItem(barbershopId: string) {
    return prisma.queueItem.findMany({
      where: { barbershopId, status: "COMPLETED" },
      select: {
        serviceId: true,
        finalPrice: true,
        whatsapp: true,
        customerName: true,
      },
    });
  },
  listService(barbershopId: string) {
    return prisma.service.findMany({
      where: { barbershopId },
      select: { id: true, price: true },
    });
  },
  listPlan() {
    return prisma.plan.findMany({
      where: { active: true },
      select: {
        id: true,
        name: true,
        price: true,
        billingCycle: true,
        tierKey: true,
        hasDashboard: true,
      },
    });
  },
};
