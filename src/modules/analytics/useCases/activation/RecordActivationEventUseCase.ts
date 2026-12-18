import { recordActivationEventRepository } from "@/modules/analytics/infra/persistence/recordActivationEventRepository";
import { injectable } from "tsyringe";

import { AppError } from "@/shared/errors/AppError";

interface RecordActivationEventDTO {
  barbershopId: string;
  event: string;
  metadata?: Record<string, unknown>;
}

@injectable()
export class RecordActivationEventUseCase {
  async execute({ barbershopId, event, metadata }: RecordActivationEventDTO) {
    const barbershop = await recordActivationEventRepository.findBarbershop(barbershopId);
    if (!barbershop) throw new AppError("Salão não encontrado", 404);

    const metric = await recordActivationEventRepository.createActivationMetricForMetric({
      barbershopId,
      event,
      metadata,
    });

    return metric;
  }
}
