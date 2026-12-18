import { prisma } from "@/libs/prismaClient";

export const completeAppointmentRepository = {
  listAppointmentItemForItemRows(requestAppointmentId: string) {
    return prisma.appointmentItem.findMany({
      where: { appointmentId: requestAppointmentId },
      select: {
        kind: true,
        commissionPercent: true,
        commissionAmount: true,
        finalPrice: true,
      },
      orderBy: { sortOrder: "asc" },
    });
  },
};
