import { getOnboardingRepository } from "@/modules/barbershops/infra/persistence/getOnboardingRepository";
import { injectable } from "tsyringe";

import { AppError } from "@/shared/errors/AppError";
import { getSegmentConfig } from "@/shared/segments";

interface OnboardingStep {
  key: string;
  label: string;
  completed: boolean;
  completedAt: Date | null;
  required: boolean;
}

const ONBOARDING_STEPS: Array<{
  key: string;
  label: (labels: OnboardingLabels) => string;
  field: string;
  required: boolean;
}> = [
  {
    key: "PROFILE",
    label: (l) => `Revisar dados do ${l.shopNoun}`,
    field: "profileConfirmedAt",
    required: true,
  },
  {
    key: "SEGMENT",
    label: (l) => `Escolher o tipo do ${l.shopNoun}`,
    field: "segmentConfirmedAt",
    required: true,
  },
  {
    key: "SCHEDULE",
    label: () => "Revisar horários",
    field: "scheduleConfirmedAt",
    required: true,
  },
  {
    key: "SERVICES",
    label: (l) => `Revisar ${l.servicePlural} sugeridos`,
    field: "servicesConfirmedAt",
    required: true,
  },
  {
    key: "OPERATION_MODE",
    label: () => "Escolher modo de atendimento",
    field: "operationModeConfirmedAt",
    required: true,
  },
  {
    key: "PUBLIC_LINK",
    label: () => "Abrir e validar o link público",
    field: "publicLinkValidatedAt",
    required: true,
  },
  {
    key: "WHATSAPP",
    label: () => "Configurar WhatsApp",
    field: "whatsappConfiguredAt",
    required: false,
  },
  {
    key: "FIRST_SERVICE",
    label: (l) => `Registrar primeiro ${l.service}`,
    field: "firstServiceCompletedAt",
    required: false,
  },
];

interface OnboardingLabels {
  shopNoun: string;
  service: string;
  servicePlural: string;
}

@injectable()
export class GetOnboardingUseCase {
  async execute(
    barbershopId: string,
    requestingUserId: string,
    requestingUserRole: string,
    requestingUserBarbershopId?: string
  ) {
    if (requestingUserRole !== "MASTER_ADMIN" && requestingUserRole !== "OWNER") {
      throw new AppError("Acesso negado", 403);
    }
    if (requestingUserRole !== "MASTER_ADMIN" && requestingUserBarbershopId !== barbershopId) {
      throw new AppError("Acesso negado", 403);
    }

    const barbershop = await getOnboardingRepository.findBarbershop(barbershopId);
    if (!barbershop) throw new AppError("Salão não encontrado", 404);

    let onboarding =
      await getOnboardingRepository.findBarbershopOnboardingForOnboarding(barbershopId);

    if (!onboarding) {
      onboarding = await getOnboardingRepository.createBarbershopOnboarding(barbershopId);
    }

    const [openDays, activeServices, shop] = await Promise.all([
      getOnboardingRepository.countSchedule(barbershopId),
      getOnboardingRepository.countService(barbershopId),
      getOnboardingRepository.findShop(barbershopId),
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

    const segmentConfig = getSegmentConfig(shop?.businessSegment ?? null);
    const labels: OnboardingLabels = {
      shopNoun: segmentConfig.labels.shopNoun,
      service: segmentConfig.labels.service,
      servicePlural: segmentConfig.labels.servicePlural,
    };

    const steps: OnboardingStep[] = ONBOARDING_STEPS.map((step) => {
      const flagged = onboarding[step.field as keyof typeof onboarding] !== null;
      return {
        key: step.key,
        label: step.label(labels),
        completed: flagged || (realOk[step.key] ?? false),
        completedAt: onboarding[step.field as keyof typeof onboarding] as Date | null,
        required: step.required,
      };
    });

    const completedRequired = steps.filter((s) => s.required && s.completed).length;
    const totalRequired = steps.filter((s) => s.required).length;
    const progress = totalRequired > 0 ? Math.round((completedRequired / totalRequired) * 100) : 0;

    const nextStep = steps.find((s) => !s.completed && s.required);
    const allRequiredDone = steps.filter((s) => s.required).every((s) => s.completed);

    return {
      steps,
      progress,
      nextStep: nextStep?.key ?? null,
      completed: onboarding.completedAt !== null || allRequiredDone,
      welcomeSeen: onboarding.welcomeSeenAt !== null,
      dismissed: onboarding.dismissedAt !== null,
      operationModeConfirmed: onboarding.operationModeConfirmedAt !== null,
    };
  }
}
