import { prisma } from "@/libs/prismaClient";

export const deadlineAlertUseCasesRepository = {
  findBarbershopForShop(deadlineBarbershopId: string) {
    return prisma.barbershop.findUnique({
      where: { id: deadlineBarbershopId },
      select: { evolutionInstanceName: true },
    });
  },
  listOfficeHoliday(barbershopId: string) {
    return prisma.officeHoliday.findMany({
      where: { barbershopId },
      select: { date: true },
    });
  },
};
