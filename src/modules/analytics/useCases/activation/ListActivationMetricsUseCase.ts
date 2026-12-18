import { listActivationMetricsRepository } from "@/modules/analytics/infra/persistence/listActivationMetricsRepository";
import { injectable } from "tsyringe";

import { AppError } from "@/shared/errors/AppError";

@injectable()
export class ListActivationMetricsUseCase {
  async execute(barbershopId: string) {
    const barbershop = await listActivationMetricsRepository.findBarbershop(barbershopId);
    if (!barbershop) throw new AppError("Salão não encontrado", 404);

    const metrics =
      await listActivationMetricsRepository.listActivationMetricForMetrics(barbershopId);

    return metrics;
  }
}
