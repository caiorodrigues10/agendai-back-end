import { prisma } from "@/libs/prismaClient";

export const updateOnboardingStepRepository = {
  findBarbershopForShop(barbershopId: string) {
    return prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: { name: true, city: true },
    });
  },
  countScheduleForOpenDays(barbershopId: string) {
    return prisma.schedule.count({ where: { barbershopId, isOpen: true } });
  },
  countService(barbershopId: string) {
    return prisma.service.count({ where: { barbershopId, active: true } });
  },
  findShopSegment(barbershopId: string) {
    return prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: { businessSegment: true },
    });
  },
  findShopOperationMode(barbershopId: string) {
    return prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: { operationMode: true },
    });
  },
  findBarbershopOnboardingForOnboarding(barbershopId: string) {
    return prisma.barbershopOnboarding.findUnique({
      where: { barbershopId },
    });
  },
  createBarbershopOnboarding({
    barbershopId,
    field,
    now,
  }: {
    barbershopId: string;
    field: string;
    now: Date;
  }) {
    return prisma.barbershopOnboarding.create({
      data: { barbershopId, [field]: now },
    });
  },
  updateBarbershopOnboarding({
    barbershopId,
    field,
    now,
  }: {
    barbershopId: string;
    field: string;
    now: Date;
  }) {
    return prisma.barbershopOnboarding.update({
      where: { barbershopId },
      data: { [field]: now },
    });
  },
  countSchedule(barbershopId: string) {
    return prisma.schedule.count({ where: { barbershopId, isOpen: true } });
  },
  findBarbershop(barbershopId: string) {
    return prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: { name: true, city: true, businessSegment: true },
    });
  },
  completeOnboarding(barbershopId: string, now: Date) {
    return prisma.barbershopOnboarding.update({
      where: { barbershopId },
      data: { completedAt: now },
    });
  },
};
