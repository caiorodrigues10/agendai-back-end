import { inject, injectable } from "tsyringe";
import { AppError } from "@/shared/errors/AppError";
import { getModuleLogger } from "@/shared/utils/logger";
import { IPrivateImageStorage } from "@/shared/container/providers/StorageProvider/IPrivateImageStorage";
import type { IReferenceImageRecord } from "../dtos/IReferenceImageDTO";
import type { IReferenceImageRepository } from "../repositories/IReferenceImageRepository";

const logger = getModuleLogger("appointments:reference-images");

/**
 * Remoção do asset privado + marcação da linha.
 *
 * Ordem importante: **o storage primeiro, o banco depois**. Se a remoção no
 * Cloudinary falhar, a linha continua como está (PENDING/ATTACHED) e o cron de
 * limpeza reprocessa depois — nunca sobra um "DELETED" com o asset vivo no
 * Cloudinary.
 *
 * Idempotente: apagar duas vezes não faz nada (o provider trata 404 como OK).
 */
@injectable()
export class ReferenceImageDeletionService {
  constructor(
    @inject("ReferenceImageStorage")
    private storage: IPrivateImageStorage
  ) {}

  async deleteAndMark(
    repository: IReferenceImageRepository,
    record: IReferenceImageRecord
  ): Promise<void> {
    if (record.status === "DELETED") return;
    try {
      await this.storage.deletePrivateObject(record.publicId);
    } catch (err) {
      logger.error(
        { err, publicId: record.publicId, imageId: record.id },
        "Falha ao remover imagem de referência do storage"
      );
      throw new AppError(
        "Não foi possível remover a imagem agora. Tente novamente.",
        503,
        undefined,
        "REFERENCE_IMAGE_DELETE_FAILED"
      );
    }
    await repository.markDeleted(record.barbershopId, record.id);
  }
}
