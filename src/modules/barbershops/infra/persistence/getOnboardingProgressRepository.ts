import { prisma } from "@/libs/prismaClient";

export const getOnboardingProgressRepository = {
  findBarbershop(barbershopId: string) {
    return prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: {
        onboardingStartedAt: true,
        onboardingCurrentStep: true,
        onboardingCompletedSteps: true,
        onboardingCompletedAt: true,
      },
    });
  },
};
