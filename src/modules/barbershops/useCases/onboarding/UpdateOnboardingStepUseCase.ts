import { updateOnboardingStepRepository } from "@/modules/barbershops/infra/persistence/updateOnboardingStepRepository";
import { injectable } from "tsyringe";

import { AppError } from "@/shared/errors/AppError";

type StepName =
  | "PROFILE"
  | "SEGMENT"
  | "SCHEDULE"
  | "SERVICES"
  | "PUBLIC_LINK"
  | "WHATSAPP"
  | "FIRST_SERVICE"
  | "OPERATION_MODE";

const STEP_FIELDS: Record<StepName, string> = {
  PROFILE: "profileConfirmedAt",
  SEGMENT: "segmentConfirmedAt",
  SCHEDULE: "scheduleConfirmedAt",
  SERVICES: "servicesConfirmedAt",
  PUBLIC_LINK: "publicLinkValidatedAt",
  WHATSAPP: "whatsappConfiguredAt",
  FIRST_SERVICE: "firstServiceCompletedAt",
  OPERATION_MODE: "operationModeConfirmedAt",
};

@injectable()
export class UpdateOnboardingStepUseCase {
  async execute(
    barbershopId: string,
    step: StepName,
    requestingUserRole: string,
    requestingUserBarbershopId?: string
  ) {
    if (requestingUserRole !== "MASTER_ADMIN" && requestingUserRole !== "OWNER") {
      throw new AppError("Acesso negado", 403);
    }
    if (requestingUserRole !== "MASTER_ADMIN" && requestingUserBarbershopId !== barbershopId) {
      throw new AppError("Acesso negado", 403);
    }

    if (!STEP_FIELDS[step]) {
      throw new AppError("Passo inválido", 400);
    }

    if (step === "PROFILE") {
      const shop = await updateOnboardingStepRepository.findBarbershopForShop(barbershopId);
      if (!shop?.name.trim() || !shop.city?.trim())
        throw new AppError("Complete o nome e a cidade do salão antes de confirmar.", 400);
    }
    if (step === "SCHEDULE") {
      const openDays = await updateOnboardingStepRepository.countScheduleForOpenDays(barbershopId);
      if (!openDays) throw new AppError("Configure pelo menos um dia de funcionamento.", 400);
    }
    if (step === "SERVICES") {
      const activeServices = await updateOnboardingStepRepository.countService(barbershopId);
      if (!activeServices) throw new AppError("Cadastre pelo menos um serviço ativo.", 400);
    }
    if (step === "SEGMENT") {
      const shop = await updateOnboardingStepRepository.findShopSegment(barbershopId);
      if (!shop) throw new AppError("Salão não encontrado.", 404);
    }
    if (step === "OPERATION_MODE") {
      const shop = await updateOnboardingStepRepository.findShopOperationMode(barbershopId);
      if (!shop) throw new AppError("Salão não encontrado.", 404);
    }

    const field = STEP_FIELDS[step];
    const now = new Date();

    let onboarding =
      await updateOnboardingStepRepository.findBarbershopOnboardingForOnboarding(barbershopId);

    if (!onboarding) {
      onboarding = await updateOnboardingStepRepository.createBarbershopOnboarding({
        barbershopId,
        field,
        now,
      });
    } else {
      onboarding = await updateOnboardingStepRepository.updateBarbershopOnboarding({
        barbershopId,
        field,
        now,
      });
    }

    const [openDays, activeServices, shop] = await Promise.all([
      updateOnboardingStepRepository.countSchedule(barbershopId),
      updateOnboardingStepRepository.countService(barbershopId),
      updateOnboardingStepRepository.findBarbershop(barbershopId),
    ]);

    const realOk: Record<string, boolean> = {
      PROFILE: Boolean(shop?.name?.trim() && shop?.city?.trim()),
      SCHEDULE: openDays > 0,
      SERVICES: activeServices > 0,
      SEGMENT: shop ? shop.businessSegment !== "OTHER" : false,
      OPERATION_MODE: false,
      PUBLIC_LINK: false,
      WHATSAPP: false,
      FIRST_SERVICE: false,
    };

    const requiredFields: Record<string, string> = {
      PROFILE: "profileConfirmedAt",
      SEGMENT: "segmentConfirmedAt",
      SCHEDULE: "scheduleConfirmedAt",
      SERVICES: "servicesConfirmedAt",
      PUBLIC_LINK: "publicLinkValidatedAt",
      OPERATION_MODE: "operationModeConfirmedAt",
    };

    const allComplete = Object.entries(requiredFields).every(([stepKey, fieldKey]) => {
      const flagged = onboarding[fieldKey as keyof typeof onboarding] !== null;
      return flagged || (realOk[stepKey] ?? false);
    });

    if (allComplete && !onboarding.completedAt) {
      await updateOnboardingStepRepository.completeOnboarding(barbershopId, now);
    }

    return { success: true, step, completedAt: now };
  }
}
