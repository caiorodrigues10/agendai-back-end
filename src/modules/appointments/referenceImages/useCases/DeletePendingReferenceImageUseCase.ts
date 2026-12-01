import { inject, injectable } from "tsyringe";
import { AppError } from "@/shared/errors/AppError";
import type { IReferenceImageRepository } from "../repositories/IReferenceImageRepository";
import { ReferenceImageDeletionService } from "../services/ReferenceImageDeletionService";
import { hashUploadToken, safeHashEquals } from "../services/referenceImageTokens";

/**
 * Apaga uma imagem de referência que ainda está PENDENTE (o cliente desistiu
 * antes de fechar o agendamento).
 *
 * Prova de posse: o cliente apresenta o **token da sessão de upload** — o
 * banco guarda só o SHA-256, então o token nunca é persistido em claro.
 */
@injectable()
export class DeletePendingReferenceImageUseCase {
  constructor(
    @inject("ReferenceImageRepository")
    private repository: IReferenceImageRepository,
    @inject(ReferenceImageDeletionService)
    private deletion: ReferenceImageDeletionService
  ) {}

  async execute(input: {
    barbershopId: string;
    id: string;
    uploadToken: string;
  }): Promise<void> {
    const record = await this.repository.findById(input.id);
    if (!record || record.barbershopId !== input.barbershopId) {
      throw new AppError(
        "Imagem de referência não encontrada.",
        404,
        undefined,
        "REFERENCE_IMAGE_NOT_FOUND"
      );
    }

    if (record.status === "DELETED") return; // idempotente

    if (record.status !== "PENDING") {
      throw new AppError(
        "Esta imagem já foi anexada a um agendamento e não pode ser removida por aqui.",
        409,
        undefined,
        "REFERENCE_IMAGE_ALREADY_ATTACHED"
      );
    }

    if (
      !record.uploadTokenHash ||
      !safeHashEquals(record.uploadTokenHash, hashUploadToken(input.uploadToken))
    ) {
      throw new AppError(
        "Sessão de upload inválida ou expirada.",
        403,
        undefined,
        "REFERENCE_IMAGE_INVALID_SESSION"
      );
    }

    await this.deletion.deleteAndMark(this.repository, record);
  }
}
