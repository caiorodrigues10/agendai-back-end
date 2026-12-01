import { AppError } from "@/shared/errors/AppError";
import { validateMagicBytes } from "@/shared/config/upload";
import { validateAndNormalizeImage } from "@/shared/utils/imageValidation";
import type { ImageSpec } from "@/shared/constants/imageSpecs";
import {
  REFERENCE_IMAGE_ALLOWED_FORMATS,
  REFERENCE_IMAGE_ALLOWED_MIME_TYPES,
  REFERENCE_IMAGE_REJECTED_MIME_MESSAGE,
} from "../constants";
import { REFERENCE_IMAGES_LIMITS } from "@/shared/segments/referenceImagesPolicy";

/**
 * Spec da imagem de referência.
 *
 * Não existe spec própria em `shared/constants/imageSpecs.ts` porque aquela
 * fonte é espelhada para o front (`theme:mirror` / `theme:check`) e a imagem
 * de referência NÃO é asset de vitrine — é mídia de cliente, com limites
 * próprios (5 MB, 6000 px, sem proporção obrigatória).
 */
export const REFERENCE_IMAGE_SPEC: ImageSpec = {
  key: "cover",
  label: "Imagem de referência",
  recommended: { width: 1600, height: 1600, aspect: "1:1" },
  maxBytes: REFERENCE_IMAGES_LIMITS.maxBytes,
  allowedMimeTypes: {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
  },
  allowedFormats: [...REFERENCE_IMAGE_ALLOWED_FORMATS],
  cloudinaryFolderSegment: "reference-images",
  cloudinaryPublicId: "reference-images",
} as ImageSpec;

export interface IValidatedReferenceImage {
  buffer: Buffer;
  width: number;
  height: number;
  bytes: number;
  format: "jpeg" | "png" | "webp";
  mimeType: string;
}

/**
 * Valida e NORMALIZA uma imagem de referência.
 *
 * Ordem (importa):
 *  1. mime declarado → precisa estar na lista (HEIC recusado com mensagem
 *     clara; não há conversão no pipeline);
 *  2. magic bytes → o conteúdo precisa bater com o tipo declarado
 *     (nada de "renomear" um `.jpg` que é PNG malformado);
 *  3. peso ANTES do decode (413) — não decodifica o que já estourou;
 *  4. decode real com `sharp` (safe decode, limite de pixels) → formato real
 *     precisa estar na lista;
 *  5. `.rotate()` + re-encode → **EXIF/GPS removidos** (o arquivo é regravado
 *     sem metadados) e orientação aplicada;
 *  6. dimensões → no máximo 6000 px por lado.
 *
 * O nome do arquivo enviado pelo cliente é IGNORADO (o `public_id` é gerado
 * pelo backend).
 */
export async function validateReferenceImage(params: {
  buffer: Buffer;
  declaredMimeType: string;
}): Promise<IValidatedReferenceImage> {
  const { buffer, declaredMimeType } = params;

  const mimeType = declaredMimeType.toLowerCase().trim();

  if (
    !(
      REFERENCE_IMAGE_ALLOWED_MIME_TYPES as readonly string[]
    ).includes(mimeType)
  ) {
    // HEIC/HEIF têm mensagem própria (o cliente provavelmente veio do iPhone).
    if (mimeType === "image/heic" || mimeType === "image/heif") {
      throw new AppError(
        REFERENCE_IMAGE_REJECTED_MIME_MESSAGE,
        400,
        undefined,
        "REFERENCE_IMAGE_UNSUPPORTED_FORMAT"
      );
    }
    throw new AppError(
      `Tipo de arquivo não permitido: "${declaredMimeType}". Aceitos: JPEG, PNG, WebP`,
      400,
      undefined,
      "REFERENCE_IMAGE_UNSUPPORTED_FORMAT"
    );
  }

  if (!buffer || buffer.byteLength === 0) {
    throw new AppError("Arquivo vazio.", 400, undefined, "REFERENCE_IMAGE_EMPTY");
  }

  if (!validateMagicBytes(buffer, mimeType)) {
    throw new AppError(
      `Arquivo corrompido ou tipo inválido: o conteúdo não corresponde a ${mimeType}`,
      400,
      undefined,
      "REFERENCE_IMAGE_TYPE_MISMATCH"
    );
  }

  const validated = await validateAndNormalizeImage({
    buffer,
    declaredMimeType: mimeType,
    spec: REFERENCE_IMAGE_SPEC,
  });

  const maxDimension = REFERENCE_IMAGES_LIMITS.maxDimension;
  if (validated.width > maxDimension || validated.height > maxDimension) {
    throw new AppError(
      `Sua imagem tem ${validated.width}×${validated.height}. O máximo permitido é ${maxDimension}×${maxDimension}.`,
      400,
      undefined,
      "REFERENCE_IMAGE_DIMENSIONS_TOO_LARGE"
    );
  }

  return {
    buffer: validated.buffer,
    width: validated.width,
    height: validated.height,
    bytes: validated.size,
    format: validated.format,
    mimeType: validated.mimeType,
  };
}
