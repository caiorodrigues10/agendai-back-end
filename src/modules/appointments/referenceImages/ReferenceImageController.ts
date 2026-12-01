import type { FastifyRequest, FastifyReply } from "fastify";
import { container } from "tsyringe";
import { z } from "zod";
import { AppError } from "@/shared/errors/AppError";
import { getModuleLogger } from "@/shared/utils/logger";
import { REFERENCE_IMAGES_LIMITS } from "@/shared/segments/referenceImagesPolicy";
import { UploadReferenceImageUseCase } from "./useCases/UploadReferenceImageUseCase";
import { DeletePendingReferenceImageUseCase } from "./useCases/DeletePendingReferenceImageUseCase";
import { UpdatePendingReferenceImageCaptionUseCase } from "./useCases/UpdatePendingReferenceImageCaptionUseCase";
import { ListAppointmentReferenceImagesUseCase } from "./useCases/ListAppointmentReferenceImagesUseCase";
import { DeleteReferenceImageUseCase } from "./useCases/DeleteReferenceImageUseCase";
import {
  GetReferenceImagesConfigUseCase,
  UpdateReferenceImagesSettingsUseCase,
} from "./useCases/ReferenceImagesConfigUseCases";

const logger = getModuleLogger("appointments:reference-images");

const paramsSchema = z.object({
  barbershopId: z.string().uuid("barbershopId inválido"),
});

const imageParamsSchema = z.object({
  barbershopId: z.string().uuid("barbershopId inválido"),
  id: z.string().uuid("id inválido"),
});

const appointmentImageParamsSchema = z.object({
  id: z.string().uuid("id inválido"),
  imageId: z.string().uuid("imageId inválido"),
});

const deletePendingSchema = z.object({
  uploadToken: z.string().min(1, "uploadToken é obrigatório").max(256),
});

const updateCaptionSchema = z.object({
  uploadToken: z.string().min(1, "uploadToken é obrigatório").max(256),
  caption: z.string().max(140, "A legenda deve ter no máximo 140 caracteres.").nullable().optional(),
});

const updateSettingsSchema = z.object({
  /** `null` volta a herdar o padrão do segmento. */
  enabled: z.boolean().nullable(),
});

/** Campos do multipart aceitos no upload. */
interface IUploadFields {
  caption?: string;
  uploadSessionId?: string;
  uploadToken?: string;
  phone?: string;
  barbershopId?: string;
}

/**
 * Controller das IMAGENS DE REFERÊNCIA.
 *
 * Rotas:
 *  · `POST   /barbershops/:barbershopId/reference-images/upload`  (público)
 *  · `DELETE /barbershops/:barbershopId/reference-images/:id`      (público)
 *  · `GET    /barbershops/:barbershopId/reference-images/config`   (público)
 *  · `PATCH  /barbershops/:barbershopId/reference-images/settings` (dono)
 *  · `POST   /appointments/reference-images/upload`                 (painel)
 *  · `GET    /appointments/:id/reference-images`                    (painel)
 *  · `DELETE /appointments/:id/reference-images/:imageId`           (dono)
 */
export class ReferenceImageController {
  // ─── Upload ──────────────────────────────────────────────────────────────

  /** Upload público (cliente na agenda). */
  async uploadPublic(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { barbershopId } = paramsSchema.parse(request.params);
    const fields = await readMultipart(request);
    await this.handleUpload(reply, {
      barbershopId,
      buffer: fields.buffer,
      mimeType: fields.mimeType,
      caption: fields.fields.caption,
      uploadSessionId: fields.fields.uploadSessionId,
      uploadToken: fields.fields.uploadToken,
      phone: fields.fields.phone,
      uploadedBy: "PUBLIC",
    });
  }

  /** Upload pelo painel do dono/staff. */
  async uploadStaff(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const user = request.user!;
    const fields = await readMultipart(request);
    const barbershopId =
      user.role === "MASTER_ADMIN"
        ? fields.fields.barbershopId ?? user.barbershopId
        : user.barbershopId;
    if (!barbershopId) {
      throw new AppError("barbershopId é obrigatório", 400);
    }
    await this.handleUpload(reply, {
      barbershopId,
      buffer: fields.buffer,
      mimeType: fields.mimeType,
      caption: fields.fields.caption,
      uploadSessionId: fields.fields.uploadSessionId,
      uploadToken: fields.fields.uploadToken,
      phone: fields.fields.phone,
      uploadedBy: "STAFF",
    });
  }

  private async handleUpload(
    reply: FastifyReply,
    input: {
      barbershopId: string;
      buffer: Buffer;
      mimeType: string;
      caption?: string;
      uploadSessionId?: string;
      uploadToken?: string;
      phone?: string;
      uploadedBy: "PUBLIC" | "STAFF";
    }
  ): Promise<void> {
    const useCase = container.resolve(UploadReferenceImageUseCase);
    const result = await useCase.execute(input);
    reply.status(201).send({
      success: true,
      message: "Imagem de referência enviada",
      data: result,
    });
  }

  // ─── Remoção da PENDING (cliente desistiu) ───────────────────────────────

  async deletePending(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { barbershopId, id } = imageParamsSchema.parse(request.params);
    const body = deletePendingSchema.parse(request.body ?? {});

    const useCase = container.resolve(DeletePendingReferenceImageUseCase);
    await useCase.execute({
      barbershopId,
      id,
      uploadToken: body.uploadToken,
    });
    reply.status(204).send();
  }

  /** Atualiza a legenda de uma imagem PENDING (ainda não anexada). */
  async updatePendingCaption(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { barbershopId, id } = imageParamsSchema.parse(request.params);
    const body = updateCaptionSchema.parse(request.body ?? {});

    const useCase = container.resolve(UpdatePendingReferenceImageCaptionUseCase);
    const result = await useCase.execute({
      barbershopId,
      id,
      uploadToken: body.uploadToken,
      caption: body.caption ?? null,
    });
    reply.send({ success: true, data: result });
  }

  // ─── Configuração ────────────────────────────────────────────────────────
  async getConfig(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { barbershopId } = paramsSchema.parse(request.params);
    const useCase = container.resolve(GetReferenceImagesConfigUseCase);
    const config = await useCase.execute(barbershopId);
    reply.send({ success: true, data: config });
  }

  async updateSettings(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { barbershopId } = paramsSchema.parse(request.params);
    const body = updateSettingsSchema.parse(request.body ?? {});

    const useCase = container.resolve(UpdateReferenceImagesSettingsUseCase);
    const config = await useCase.execute({
      barbershopId,
      enabled: body.enabled,
      requestingUser: request.user!,
    });
    reply.send({ success: true, data: config });
  }

  // ─── Galeria do painel ───────────────────────────────────────────────────

  async list(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { id } = appointmentImageParamsSchema.pick({ id: true }).parse(request.params);
    const useCase = container.resolve(ListAppointmentReferenceImagesUseCase);
    const images = await useCase.execute(id, request.user!);
    reply.send({ success: true, data: images });
  }

  async delete(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { id, imageId } = appointmentImageParamsSchema.parse(request.params);
    const useCase = container.resolve(DeleteReferenceImageUseCase);
    await useCase.execute({
      appointmentId: id,
      imageId,
      requestingUser: request.user!,
    });
    reply.status(204).send();
  }
}

/**
 * Lê o multipart do upload (1 arquivo + campos de texto).
 *
 * Usa `request.parts()` (e não `request.file()`) porque os campos podem
 * chegar em qualquer ordem em relação ao arquivo — o `file()` só enxerga os
 * campos que vieram ANTES do arquivo.
 */
async function readMultipart(request: FastifyRequest): Promise<{
  buffer: Buffer;
  mimeType: string;
  fields: IUploadFields;
}> {
  let buffer: Buffer | null = null;
  let mimeType = "";
  const fields: IUploadFields = {};

  const parts = request.parts({
    limits: {
      files: 1,
      fields: 6,
      fileSize: REFERENCE_IMAGES_LIMITS.maxBytes,
    },
  });

  for await (const part of parts) {
    if (part.type === "file") {
      if (buffer) {
        // Consome o stream para não travar o socket.
        await part.toBuffer().catch(() => undefined);
        continue;
      }
      mimeType = part.mimetype ?? "";
      try {
        buffer = await part.toBuffer();
      } catch (err) {
        const code = (err as { code?: string })?.code;
        if (code === "FST_ERR_CTP_BODY_TOO_LARGE") {
          throw new AppError(
            `Arquivo muito grande. Máximo permitido: ${
              REFERENCE_IMAGES_LIMITS.maxBytes / (1024 * 1024)
            } MB`,
            413,
            undefined,
            "REFERENCE_IMAGE_TOO_LARGE"
          );
        }
        logger.error({ err }, "Falha ao ler o arquivo enviado");
        throw new AppError(
          "Não foi possível ler a imagem enviada. Tente novamente.",
          400,
          undefined,
          "REFERENCE_IMAGE_UPLOAD_FAILED"
        );
      }
    } else {
      const value = typeof part.value === "string" ? part.value : "";
      if (part.fieldname === "caption") fields.caption = value;
      else if (part.fieldname === "uploadSessionId") fields.uploadSessionId = value;
      else if (part.fieldname === "uploadToken") fields.uploadToken = value;
      else if (part.fieldname === "phone") fields.phone = value;
      else if (part.fieldname === "barbershopId") fields.barbershopId = value;
    }
  }

  if (!buffer) {
    throw new AppError(
      "Nenhuma imagem foi enviada.",
      400,
      undefined,
      "REFERENCE_IMAGE_EMPTY"
    );
  }

  return { buffer, mimeType, fields };
}
