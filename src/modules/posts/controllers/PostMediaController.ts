import { FastifyReply, FastifyRequest } from "fastify";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { container } from "tsyringe";
import { prisma } from "@/libs/prismaClient";
import { AppError } from "@/shared/errors/AppError";
import { IStorageProvider } from "@/shared/container/providers/StorageProvider/IStorageProvider";
import { ALLOWED_LOGO_MIME_TYPES, MAX_UPLOAD_SIZE_BYTES, validateMagicBytes } from "@/shared/config/upload";
import { COVER_IMAGE_SPEC, type ImageSpec } from "@/shared/constants/imageSpecs";
import { validateAndNormalizeImage } from "@/shared/utils/imageValidation";
import { GALLERY_MAX_PHOTOS } from "../gallery";

const mediaShopSchema = z.object({ barbershopId: z.string().uuid() });
const galleryFlag = z.enum(["true", "false"]).transform(value => value === "true");
const mediaListSchema = mediaShopSchema.extend({ inGallery: galleryFlag.optional() });
const mediaSelect = { id: true, url: true, mimeType: true, size: true, createdAt: true, inGallery: true } as const;
const mediaIdSchema = z.object({ id: z.string().uuid() });
// Fotos de posts não têm a proporção/dimensões de uma capa. Reutilizamos a
// decodificação e remoção de EXIF, aceitando fotos de qualquer orientação.
const POST_IMAGE_SPEC: ImageSpec = {
  ...COVER_IMAGE_SPEC,
  label: "Foto do post",
  minWidth: 1,
  minHeight: 1,
  maxWidth: Number.MAX_SAFE_INTEGER,
  maxHeight: Number.MAX_SAFE_INTEGER,
  ratioTolerance: Number.POSITIVE_INFINITY,
  maxBytes: MAX_UPLOAD_SIZE_BYTES,
};

async function readPostImage(request: FastifyRequest) {
  try {
    let buffer: Buffer | undefined;
    let mimeType = "";
    let inGallery = false;
    for await (const part of request.parts({ limits: { fileSize: MAX_UPLOAD_SIZE_BYTES, files: 1, fields: 1 } })) {
      if (part.type === "field") {
        if (part.fieldname !== "inGallery") throw new AppError("Campo de upload inválido.", 400);
        inGallery = galleryFlag.parse(part.value);
      } else {
        mimeType = part.mimetype;
        if (!ALLOWED_LOGO_MIME_TYPES[mimeType]) throw new AppError("Formato inválido. Envie JPG, PNG ou WebP.", 400);
        buffer = await part.toBuffer();
        if (part.file.truncated || buffer.byteLength > MAX_UPLOAD_SIZE_BYTES) {
          throw new AppError("A imagem deve ter no máximo 5 MB. Envie um arquivo menor.", 413);
        }
      }
    }
    if (!buffer) throw new AppError("Nenhuma imagem enviada.", 400);
    if (!validateMagicBytes(buffer, mimeType)) throw new AppError("A imagem parece corrompida.", 400);
    const image = await validateAndNormalizeImage({ buffer, declaredMimeType: mimeType, spec: POST_IMAGE_SPEC });
    if (image.size > MAX_UPLOAD_SIZE_BYTES) throw new AppError("A imagem deve ter no máximo 5 MB. Envie um arquivo menor.", 413);
    return { image, inGallery };
  } catch (error) {
    const failure = error as { code?: string; statusCode?: number } | null;
    if (failure?.code === "FST_REQ_FILE_TOO_LARGE" || failure?.statusCode === 413) {
      throw new AppError("A imagem deve ter no máximo 5 MB. Envie um arquivo menor.", 413);
    }
    throw error;
  }
}

function ensureTenant(request: FastifyRequest, barbershopId: string) {
  const user = request.user!;
  if (user.role !== "MASTER_ADMIN" && user.barbershopId !== barbershopId) {
    throw new AppError("Acesso negado: mídia não pertence ao seu salão", 403);
  }
}

export class PostMediaController {
  async list(request: FastifyRequest, reply: FastifyReply) {
    const { barbershopId, inGallery } = mediaListSchema.parse(request.query);
    ensureTenant(request, barbershopId);
    const data = await prisma.postMedia.findMany({
      where: { barbershopId, ...(inGallery !== undefined && { inGallery }) },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: mediaSelect,
    });
    return reply.send({ success: true, data });
  }

  async upload(request: FastifyRequest, reply: FastifyReply) {
    const { barbershopId } = mediaShopSchema.parse(request.params);
    ensureTenant(request, barbershopId);
    const { image, inGallery } = await readPostImage(request);
    const extension = ALLOWED_LOGO_MIME_TYPES[image.mimeType];
    const storage = container.resolve<IStorageProvider>("ImageStorageProvider");
    const uploaded = await storage.uploadBuffer("posts-media", `media-${barbershopId}-${randomUUID()}.${extension}`, image.buffer, image.mimeType);
    let media;
    try {
      const data = { barbershopId, uploadedById: request.user!.id, url: uploaded.publicUrl, objectName: uploaded.objectName, mimeType: image.mimeType, size: image.size, inGallery };
      if (inGallery) {
        media = await prisma.$transaction(async tx => {
          // Serializa apenas a reserva da vaga e a gravação por salão.
          await tx.$queryRaw`SELECT id FROM barbershops WHERE id = ${barbershopId}::uuid FOR UPDATE`;
          const count = await tx.postMedia.count({ where: { barbershopId, inGallery: true } });
          if (count >= GALLERY_MAX_PHOTOS) {
            throw new AppError(`Sua galeria já tem ${GALLERY_MAX_PHOTOS} fotos. Remova uma foto para enviar outra.`, 409);
          }
          return tx.postMedia.create({ data, select: mediaSelect });
        });
      } else {
        media = await prisma.postMedia.create({ data, select: mediaSelect });
      }
    } catch (error) {
      try { await storage.deleteObject(uploaded.objectName); }
      catch (cleanupError) { request.log?.warn({ err: cleanupError }, "Falha ao limpar upload de post não salvo"); }
      throw error;
    }
    return reply.status(201).send({ success: true, data: media });
  }

  async remove(request: FastifyRequest, reply: FastifyReply) {
    const { id } = mediaIdSchema.parse(request.params);
    const media = await prisma.postMedia.findUnique({ where: { id } });
    if (!media) throw new AppError("Imagem não encontrada.", 404);
    ensureTenant(request, media.barbershopId);
    const inUse = await prisma.feedPost.count({ where: { OR: [{ primaryMediaId: id }, { secondaryMediaId: id }], status: { notIn: ["PUBLISHED"] } } });
    if (inUse > 0) throw new AppError("Remova a imagem dos rascunhos ou posts agendados antes de excluir.", 409);
    // Roteia pela origem do asset: URL do Cloudinary → ImageStorageProvider; GCS legado → StorageProvider
    const { deleteImageAsset } = await import("@/shared/utils/imageAssetDeletion");
    await deleteImageAsset({
      imageProvider: container.resolve<IStorageProvider>("ImageStorageProvider"),
      legacyProvider: container.resolve<IStorageProvider>("StorageProvider"),
      publicUrl: media.url,
      context: "PostMediaRemove",
    });
    await prisma.postMedia.delete({ where: { id } });
    return reply.send({ success: true });
  }
}
