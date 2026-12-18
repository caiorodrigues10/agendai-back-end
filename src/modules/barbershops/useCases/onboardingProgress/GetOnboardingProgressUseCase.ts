import { getOnboardingProgressRepository } from "@/modules/barbershops/infra/persistence/getOnboardingProgressRepository";
import { injectable } from "tsyringe";

import { AppError } from "@/shared/errors/AppError";

@injectable()
export class GetOnboardingProgressUseCase {
  async execute(barbershopId: string) {
    const barbershop = await getOnboardingProgressRepository.findBarbershop(barbershopId);
    if (!barbershop) throw new AppError("Salão não encontrado", 404);

    return {
      startedAt: barbershop.onboardingStartedAt,
      currentStep: barbershop.onboardingCurrentStep,
      completedSteps: barbershop.onboardingCompletedSteps,
      completedAt: barbershop.onboardingCompletedAt,
    };
  }
}
