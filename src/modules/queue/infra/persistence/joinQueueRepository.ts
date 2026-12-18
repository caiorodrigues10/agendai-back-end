import { prisma } from "@/libs/prismaClient";

export const joinQueueRepository = {
  findService(dataServiceId: string, dataBarbershopId: string) {
    return prisma.service.findFirst({
      where: {
        id: dataServiceId,
        barbershopId: dataBarbershopId,
        active: true,
      },
      select: { id: true },
    });
  },
  findQueueItemForExistingByKey(dataBarbershopId: string, activeIdentityKey: string) {
    return prisma.queueItem.findFirst({
      where: {
        barbershopId: dataBarbershopId,
        activeIdentityKey,
        status: { in: ["WAITING", "IN_CHAIR"] },
      },
      select: { id: true },
    });
  },
};
