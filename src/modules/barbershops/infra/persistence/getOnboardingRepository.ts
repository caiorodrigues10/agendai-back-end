import { prisma } from "@/libs/prismaClient";

export const getOnboardingRepository = {
  findBarbershop(barbershopId: string) {
    return prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: { id: true },
    });
  },
  findBarbershopOnboardingForOnboarding(barbershopId: string) {
    return prisma.barbershopOnboarding.findUnique({
      where: { barbershopId },
    });
  },
  createBarbershopOnboarding(barbershopId: string) {
    return prisma.barbershopOnboarding.create({
      data: { barbershopId },
    });
  },
  countSchedule(barbershopId: string) {
    return prisma.schedule.count({ where: { barbershopId, isOpen: true } });
  },
  countService(barbershopId: string) {
    return prisma.service.count({ where: { barbershopId, active: true } });
  },
  findShop(barbershopId: string) {
    return prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: { name: true, city: true, businessSegment: true },
    });
  },
};
