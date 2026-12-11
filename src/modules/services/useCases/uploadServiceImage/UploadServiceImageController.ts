import { randomUUID } from "node:crypto";
import { FastifyReply, FastifyRequest } from "fastify";
import { container } from "tsyringe";
import { AppError } from "@/shared/errors/AppError";
import { ALLOWED_LOGO_MIME_TYPES, MAX_UPLOAD_SIZE_BYTES, validateMagicBytes } from "@/shared/config/upload";
import { IStorageProvider } from "@/shared/container/providers/StorageProvider/IStorageProvider";
import { UpdateServiceUseCase } from "../updateService/UpdateServiceUseCase";
import { GetServiceUseCase } from "../getService/GetServiceUseCase";
import { assertShopAccess } from "@/modules/barbershops/utils/assertShopAccess";

export class UploadServiceImageController {
  async handle(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { id } = request.params as { id: string };
    const getService = container.resolve(GetServiceUseCase);
    const service = await getService.execute(id, undefined, { includeInternal: true });
    assertShopAccess(request.user, service.barbershopId);

    const file = await request.file({ limits: { files: 1, fields: 0, fileSize: MAX_UPLOAD_SIZE_BYTES } });
    if (!file) throw new AppError("Envie uma imagem no campo file", 400);
    const mimeType = file.mimetype;
    const extension = ALLOWED_LOGO_MIME_TYPES[mimeType];
    if (!extension) throw new AppError("Use uma imagem JPEG, PNG ou WebP", 400);
    const buffer = await file.toBuffer();
    if (!validateMagicBytes(buffer, mimeType)) throw new AppError("Arquivo de imagem inválido", 400);

    const storage = container.resolve<IStorageProvider>("ImageStorageProvider");
    const uploaded = await storage.uploadBuffer(
      `services/${service.barbershopId}`,
      `${id}-${randomUUID()}.${extension}`,
      buffer,
      mimeType,
    );
    const updated = await container.resolve(UpdateServiceUseCase).execute(
      id,
      { imageUrl: uploaded.publicUrl },
      request.user,
    );
    reply.send({ success: true, data: { imageUrl: updated.imageUrl } });
  }
}
