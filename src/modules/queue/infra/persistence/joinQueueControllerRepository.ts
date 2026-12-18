import { prisma } from "@/libs/prismaClient";

export const joinQueueControllerRepository = {
  findQueueItemForResponsible(dataBarbershopId: string, dataResponsibleSessionId: string) {
    return prisma.queueItem.findFirst({
      where: {
        barbershopId: dataBarbershopId,
        customerId: dataResponsibleSessionId,
        status: { in: ["WAITING", "IN_CHAIR"] },
        responsibleQueueItemId: null,
      },
      orderBy: { joinedAt: "desc" },
      select: { id: true, whatsapp: true },
    });
  },
  findBarbershopForShop(dataBarbershopId: string, dataServiceId: string) {
    return prisma.barbershop.findUnique({
      where: { id: dataBarbershopId },
      select: {
        whatsapp: true,
        name: true,
        evolutionInstanceName: true,
        services: {
          where: { id: dataServiceId },
          select: { name: true },
        },
      },
    });
  },
};
