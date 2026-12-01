import { container } from "tsyringe";
import { getModuleLogger } from "@/shared/utils/logger";
import type { IReferenceImageRepository } from "../repositories/IReferenceImageRepository";
import { ReferenceImageDeletionService } from "./ReferenceImageDeletionService";

const logger = getModuleLogger("appointments:reference-images");

/**
 * Remove as imagens de referência de um agendamento cancelado.
 *
 * Chamada no cancelamento (público e painel) para apagar a mídia de cliente
 * **na hora** (LGPD). É best-effort: se o storage falhar, o cron
 * `referenceImagesCleanup` reprocessa o agendamento cancelado depois.
 */
export async function purgeAppointmentReferenceImages(
  barbershopId: string,
  appointmentId: string
): Promise<number> {
  try {
    // No caminho de unidade o container não registra o repositório — aí não
    // há imagem para apagar mesmo (nada foi gravado no Postgres).
    if (!container.isRegistered("ReferenceImageRepository")) return 0;

    const repository = container.resolve<IReferenceImageRepository>(
      "ReferenceImageRepository"
    );
    const deletion = container.resolve(ReferenceImageDeletionService);

    const records = await repository.listByAppointment(barbershopId, appointmentId);
    let removed = 0;
    for (const record of records) {
      try {
        await deletion.deleteAndMark(repository, record);
        removed += 1;
      } catch (err) {
        logger.error(
          { err, imageId: record.id, appointmentId },
          "Falha ao remover imagem de referência no cancelamento (o cron reprocessa)"
        );
      }
    }
    return removed;
  } catch (err) {
    logger.error(
      { err, appointmentId },
      "Falha ao purgar imagens de referência do agendamento cancelado"
    );
    return 0;
  }
}
