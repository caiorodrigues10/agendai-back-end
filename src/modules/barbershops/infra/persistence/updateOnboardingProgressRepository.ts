import { prisma } from "@/libs/prismaClient";

export const updateOnboardingProgressRepository = {
  findBarbershop(barbershopId: string) {
    return prisma.barbershop.findUnique({ where: { id: barbershopId } });
  },
  updateBarbershopForUpdated({
    barbershopId,
    startedAt,
    step,
    completedSteps,
    completedAt,
  }: {
    barbershopId: string;
    startedAt: Date;
    step: string;
    completedSteps: string[];
    completedAt: Date | null;
  }) {
    return prisma.barbershop.update({
      where: { id: barbershopId },
      data: {
        onboardingStartedAt: startedAt,
        onboardingCurrentStep: step,
        onboardingCompletedSteps: completedSteps,
        onboardingCompletedAt: completedAt,
      },
      select: {
        onboardingStartedAt: true,
        onboardingCurrentStep: true,
        onboardingCompletedSteps: true,
        onboardingCompletedAt: true,
      },
    });
  },
};
