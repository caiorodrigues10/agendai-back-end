import { prisma } from "@/libs/prismaClient";

export const changeOperationModeRepository = {
  countQueueItem(barbershopId: string) {
    return prisma.queueItem.count({
      where: {
        barbershopId,
        status: { in: ["WAITING", "IN_CHAIR"] },
      },
    });
  },
  countAppointment(barbershopId: string) {
    return prisma.appointment.count({
      where: {
        barbershopId,
        status: { in: ["CONFIRMED", "CHECKED_IN"] },
        date: { gte: new Date() },
      },
    });
  },
  createAuditLog({
    requestingUserId,
    barbershopId,
    shop,
    operationMode,
  }: {
    requestingUserId: string;
    barbershopId: string;
    shop: import("@/modules/barbershops/dtos/IBarbershopResponseDTO").IBarbershopResponseDTO;
    operationMode: import("@prisma/client").$Enums.OperationMode;
  }) {
    return prisma.auditLog.create({
      data: {
        userId: requestingUserId,
        action: "CHANGE_OPERATION_MODE",
        resource: "Barbershop",
        resourceId: barbershopId,
        details: JSON.stringify({
          from: shop.operationMode,
          to: operationMode,
        }),
        barbershopId,
      },
    });
  },
};
