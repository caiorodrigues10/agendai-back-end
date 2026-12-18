import { prisma } from "@/libs/prismaClient";

export const setShopStatusRepository = {
  findBarbershopForGetStatus(barbershopId: string) {
    return prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: {
        id: true,
        openingMode: true,
        manualStatus: true,
        queueClosedAt: true,
      },
    });
  },
  updateBarbershop(
    barbershopId: string,
    data: {
      manualStatus?: "AUTO" | "OPEN" | "CLOSED" | undefined;
      manualStatusSetAt?: Date | null | undefined;
      queueClosedAt?: Date | null | undefined;
    }
  ) {
    return prisma.barbershop.update({ where: { id: barbershopId }, data });
  },
};
