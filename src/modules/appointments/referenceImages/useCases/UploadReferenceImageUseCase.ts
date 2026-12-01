import { randomUUID } from "node:crypto";
import { inject, injectable } from "tsyringe";
import { AppError } from "@/shared/errors/AppError";
import { getModuleLogger } from "@/shared/utils/logger";
import { IPrivateImageStorage } from "@/shared/container/providers/StorageProvider/IPrivateImageStorage";
import { REFERENCE_IMAGES_LIMITS } from "@/shared/segments/referenceImagesPolicy";
import type { IReferenceImageRepository } from "../repositories/IReferenceImageRepository";
import type { ReferenceImageUploader } from "../dtos/IReferenceImageDTO";
import { ReferenceImagesAvailabilityService } from "../services/ReferenceImagesAvailabilityService";
import { validateReferenceImage } from "../services/validateReferenceImage";
import {
  generateUploadToken,
  hashUploadToken,
  normalizeReferenceUploadPhone,
  safeHashEquals,
} from "../services/referenceImageTokens";
import {
  MAX_PENDING_REFERENCE_IMAGES_PER_PHONE,
  MAX_PENDING_REFERENCE_IMAGES_PER_SHOP,
  referenceImagePublicId,
} from "../constants";
import { getReferenceImagesSettings } from "../config";

const logger = getModuleLogger("appointments:reference-images");

export interface IUploadReferenceImageDTO {
  barbershopId: string;
  buffer: Buffer;
  mimeType: string;
  caption?: string | null;
  /** `PUBLIC` = cliente na agenda; `STAFF` = painel do dono. */
  uploadedBy: ReferenceImageUploader;
  /** Sessão de upload existente (para continuar o mesmo grupo de imagens). */
  uploadSessionId?: string | null;
  /** Token da sessão de upload (prova de posse). */
  uploadToken?: string | null;
  /** Telefone do cliente (prova alternativa de posse). */
  phone?: string | null;
}

export interface IUploadReferenceImageResult {
  id: string;
  /** Sessão de upload (UUID gerado pelo backend). */
  uploadSessionId: string;
  /** Token da sessão — o cliente o apresenta para apagar/apender. */
  uploadToken: string;
  caption: string | null;
  width: number;
  height: number;
  bytes: number;
  format: string;
  /** Expiração da órfã (vira vínculo quando o agendamento é criado). */
  expiresAt: Date;
}

/**
 * Envia uma imagem de referência.
 *
 * Caminho: **cliente → backend → Cloudinary** (multipart). O cliente NUNCA
 * fala com o Cloudinary: não há credencial livre no browser e o servidor é o
 * único que pode validar magic bytes, tipo real, dimensões e remover EXIF/GPS
 * antes de gravar.
 *
 * O asset é PRIVADO (`type: authenticated`) e fica na pasta do salão
 * (`agendaja/{barbershopId}/reference-images/{uuid}`) — o `public_id` é gerado
 * aqui, o nome do arquivo do cliente é ignorado.
 */
@injectable()
export class UploadReferenceImageUseCase {
  constructor(
    @inject("ReferenceImageRepository")
    private repository: IReferenceImageRepository,
    @inject("ReferenceImageStorage")
    private storage: IPrivateImageStorage,
    @inject(ReferenceImagesAvailabilityService)
    private availability: ReferenceImagesAvailabilityService
  ) {}

  async execute(
    data: IUploadReferenceImageDTO
  ): Promise<IUploadReferenceImageResult> {
    // 1. O salão/segmento aceita imagens de referência? (403 se não)
    await this.availability.assertEnabled(data.barbershopId);

    // 2. Legenda (opcional, ≤ 140 chars).
    const caption = normalizeCaption(data.caption);

    // 3. Rate limit interno por salão (PENDINGS acumulados) e por telefone.
    const pending = await this.repository.countPendingByBarbershop(
      data.barbershopId
    );
    if (pending >= MAX_PENDING_REFERENCE_IMAGES_PER_SHOP) {
      throw new AppError(
        "Este salão recebeu muitas imagens referência. Tente novamente em alguns minutos.",
        429,
        undefined,
        "REFERENCE_IMAGE_RATE_LIMITED"
      );
    }

    const normalizedPhone = normalizeReferenceUploadPhone(data.phone);
    if (normalizedPhone) {
      const pendingForPhone = await this.repository.countPendingByPhone(
        data.barbershopId,
        normalizedPhone
      );
      if (pendingForPhone >= MAX_PENDING_REFERENCE_IMAGES_PER_PHONE) {
        throw new AppError(
          "Você já enviou muitas imagens. Tente novamente em alguns minutos.",
          429,
          undefined,
          "REFERENCE_IMAGE_RATE_LIMITED"
        );
      }
    }

    // 4. Validação real (magic bytes + tipo + decode + EXIF removido + px).
    const validated = await validateReferenceImage({
      buffer: data.buffer,
      declaredMimeType: data.mimeType,
    });

    // 5. Sessão de upload: o backend gera id + token; o cliente continua a
    //    sessão apresentando os dois.
    const session = await this.resolveSession(data);
    const tokenHash = hashUploadToken(session.uploadToken);

    // 6. Subida ao storage privado.
    const uniqueId = randomUUID();
    const publicId = referenceImagePublicId(data.barbershopId, uniqueId);
    try {
      await this.storage.uploadPrivateBuffer({
        folder: `agendaja/${data.barbershopId}/reference-images`,
        publicId,
        buffer: validated.buffer,
        mimeType: validated.mimeType,
      });
    } catch (err) {
      logger.error(
        { err, barbershopId: data.barbershopId },
        "Falha ao enviar imagem de referência ao storage"
      );
      // O agendamento NÃO depende da imagem: a falha aqui é do upload, com
      // mensagem clara, e o cliente continua podendo agendar sem imagem.
      throw new AppError(
        "Não foi possível enviar a imagem agora. Tente de novo ou continue sem imagem.",
        503,
        undefined,
        "REFERENCE_IMAGE_UPLOAD_FAILED"
      );
    }

    // 7. Persistência (PENDING, órfã com TTL).
    const expiresAt = new Date(
      Date.now() + getReferenceImagesSettings().orphanTtlHours * 60 * 60 * 1000
    );
    try {
      const record = await this.repository.create({
        barbershopId: data.barbershopId,
        publicId,
        caption,
        width: validated.width,
        height: validated.height,
        bytes: validated.bytes,
        format: validated.format,
        uploadedBy: data.uploadedBy,
        uploadSessionId: session.uploadSessionId,
        uploadPhone: normalizedPhone,
        uploadTokenHash: tokenHash,
        expiresAt,
      });

      return {
        id: record.id,
        uploadSessionId: session.uploadSessionId,
        uploadToken: session.uploadToken,
        caption: record.caption,
        width: record.width,
        height: record.height,
        bytes: record.bytes,
        format: record.format,
        expiresAt,
      };
    } catch (err) {
      // A linha não gravou: o asset no Cloudinary viraria órfão invisível.
      await this.storage
        .deletePrivateObject(publicId)
        .catch((cleanupErr: unknown) => {
          logger.error(
            { err: cleanupErr, publicId },
            "Falha ao remover asset órfão do Cloudinary"
          );
        });
      throw err;
    }
  }

  /**
   * Resolve a sessão de upload.
   *
   * - Sem sessão informada → cria uma nova (id + token gerados aqui).
   * - Com sessão informada → valida o token; token errado = 403 (não cria
   *   outra sessão em silêncio, senão o cliente perde o grupo).
   */
  private async resolveSession(data: IUploadReferenceImageDTO): Promise<{
    uploadSessionId: string;
    uploadToken: string;
  }> {
    const sessionId = data.uploadSessionId?.trim();
    const token = data.uploadToken?.trim();

    if (!sessionId && !token) {
      const uploadToken = generateUploadToken();
      return { uploadSessionId: randomUUID(), uploadToken };
    }

    if (!sessionId || !token) {
      throw new AppError(
        "Sessão de upload inválida.",
        400,
        undefined,
        "REFERENCE_IMAGE_INVALID_SESSION"
      );
    }

    const session = await this.repository.findSession(data.barbershopId, sessionId);
    if (!session || !session.uploadTokenHash) {
      throw new AppError(
        "Sessão de upload inválida ou expirada.",
        403,
        undefined,
        "REFERENCE_IMAGE_INVALID_SESSION"
      );
    }
    if (!safeHashEquals(session.uploadTokenHash, hashUploadToken(token))) {
      throw new AppError(
        "Sessão de upload inválida ou expirada.",
        403,
        undefined,
        "REFERENCE_IMAGE_INVALID_SESSION"
      );
    }
    return { uploadSessionId: sessionId, uploadToken: token };
  }
}

/** Legenda normalizada (trim + limite de 140). */
export function normalizeCaption(caption: string | null | undefined): string | null {
  if (!caption) return null;
  const trimmed = caption.trim();
  if (!trimmed) return null;
  if (trimmed.length > REFERENCE_IMAGES_LIMITS.maxCaptionLength) {
    throw new AppError(
      `A legenda deve ter no máximo ${REFERENCE_IMAGES_LIMITS.maxCaptionLength} caracteres.`,
      400,
      undefined,
      "REFERENCE_IMAGE_CAPTION_TOO_LONG"
    );
  }
  return trimmed;
}
