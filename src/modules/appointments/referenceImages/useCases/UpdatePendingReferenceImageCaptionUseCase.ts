import { inject, injectable } from "tsyringe";
import { AppError } from "@/shared/errors/AppError";
import { REFERENCE_IMAGES_LIMITS } from "@/shared/segments/referenceImagesPolicy";
import type { IReferenceImageRepository } from "../repositories/IReferenceImageRepository";
import { hashUploadToken, safeHashEquals } from "../services/referenceImageTokens";
import { normalizeCaption } from "./UploadReferenceImageUseCase";

/**
 * Atualiza a LEGENDA de uma imagem de referência que ainda está PENDENTE.
 *
 * Por que só PENDING: o upload acontece **antes** do agendamento (o cliente
 * escolhe a foto e digita a legenda enquanto a imagem sobe). Editar a legenda
 * depois de anexada mudaria o histórico do que o cliente pediu — e o vínculo
 * já é histórico no banco.
 *
 * Prova de posse: o cliente apresenta o **token da sessão de upload** — o
 * banco guarda só o SHA-256, então o token nunca é persistido em claro.
 */
@injectable()
export class UpdatePendingReferenceImageCaptionUseCase {
  constructor(
    @inject("ReferenceImageRepository")
    private repository: IReferenceImageRepository
  ) {}

  async execute(input: {
    barbershopId: string;
    id: string;
    uploadToken: string;
    caption: string | null | undefined;
  }): Promise<{ caption: string | null }> {
    const record = await this.repository.findById(input.id);
    if (!record || record.barbershopId !== input.barbershopId) {
      throw new AppError(
        "Imagem de referência não encontrada.",
        404,
        undefined,
        "REFERENCE_IMAGE_NOT_FOUND"
      );
    }

    if (record.status === "DELETED") {
      throw new AppError(
        "Esta imagem foi removida.",
        404,
        undefined,
        "REFERENCE_IMAGE_NOT_FOUND"
      );
    }

    if (record.status !== "PENDING") {
      throw new AppError(
        "A legenda só pode ser alterada antes de finalizar o agendamento.",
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

    const caption = normalizeCaption(input.caption);
    if ((caption ?? null) !== (record.caption ?? null)) {
      await this.repository.updateCaption(input.barbershopId, input.id, caption);
    }

    return { caption };
  }
}

/** Limite exposto para o front (o front valida antes de enviar). */
export const REFERENCE_IMAGE_CAPTION_MAX_LENGTH =
  REFERENCE_IMAGES_LIMITS.maxCaptionLength;
