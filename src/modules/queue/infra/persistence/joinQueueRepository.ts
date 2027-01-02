import { prisma } from "@/libs/prismaClient";

export const joinQueueRepository = {
  findService(dataServiceId: string, dataBarbershopId: string) {
    return prisma.service.findFirst({
      where: {
        id: dataServiceId,
        barbershopId: dataBarbershopId,
        active: true,
      },
      select: { id: true, area: true },
    });
  },
  findAreaHours(barbershopId: string, area: "HAIR" | "NAILS" | "LASH") {
    return Promise.all([
      prisma.areaSchedule.findMany({ where: { barbershopId, area } }),
      prisma.barbershop.findUnique({ where: { id: barbershopId }, select: { timezone: true } }),
    ]);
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
