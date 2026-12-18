import { updateOnboardingProgressRepository } from "@/modules/barbershops/infra/persistence/updateOnboardingProgressRepository";
import { injectable } from "tsyringe";

import { AppError } from "@/shared/errors/AppError";

interface UpdateOnboardingProgressDTO {
  barbershopId: string;
  step: string;
  completedSteps: string[];
}

@injectable()
export class UpdateOnboardingProgressUseCase {
  async execute({ barbershopId, step, completedSteps }: UpdateOnboardingProgressDTO) {
    const barbershop = await updateOnboardingProgressRepository.findBarbershop(barbershopId);
    if (!barbershop) throw new AppError("Salão não encontrado", 404);

    const now = new Date();
    const startedAt = barbershop.onboardingStartedAt || now;

    const completedAt = completedSteps.length > 0 ? now : barbershop.onboardingCompletedAt;

    const updated = await updateOnboardingProgressRepository.updateBarbershopForUpdated({
      barbershopId,
      startedAt,
      step,
      completedSteps,
      completedAt,
    });

    return updated;
  }
}
