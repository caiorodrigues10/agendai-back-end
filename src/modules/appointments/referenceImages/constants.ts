/**
 * Constantes do módulo de IMAGENS DE REFERÊNCIA.
 *
 * A pasta do asset segue o padrão já usado no repo
 * (`agendaja/{barbershopId}/{folder}` — ver `shared/constants/imageSpecs.ts`):
 * cada salão tem sua própria pasta, então um asset de um salão nunca é
 * endereçável dentro da pasta de outro.
 */

/** Segmento de pasta (dentro de `agendaja/{barbershopId}`). */
export const REFERENCE_IMAGE_FOLDER_SEGMENT = "reference-images";

/** Pasta do tenant no storage. */
export function referenceImageFolder(barbershopId: string): string {
  return `agendaja/${barbershopId}/${REFERENCE_IMAGE_FOLDER_SEGMENT}`;
}

/**
 * `public_id` do asset — gerado pelo BACKEND (UUID), nunca pelo cliente.
 * O nome do arquivo enviado pelo cliente é ignorado por completo.
 */
export function referenceImagePublicId(
  barbershopId: string,
  uniqueId: string
): string {
  return `${referenceImageFolder(barbershopId)}/${uniqueId}`;
}

/** TTL padrão da órfã (PENDING sem agendamento). */
export const DEFAULT_REFERENCE_IMAGE_ORPHAN_TTL_HOURS = 24;

/** Retenção padrão após a conclusão do atendimento (dias). */
export const DEFAULT_REFERENCE_IMAGE_RETENTION_DAYS = 90;

/** TTL padrão da URL assinada de leitura (segundos). */
export const DEFAULT_REFERENCE_IMAGE_SIGNED_URL_TTL_SECONDS = 300;

/** Limite de PENDINGS por salão (rate limit interno por tenant). */
export const MAX_PENDING_REFERENCE_IMAGES_PER_SHOP = 50;

/** Limite de PENDINGS por telefone dentro de um salão. */
export const MAX_PENDING_REFERENCE_IMAGES_PER_PHONE = 10;

/** Limite de uploads por IP na rota pública (por janela de 1 minuto). */
export const PUBLIC_UPLOAD_RATE_LIMIT_MAX = 10;

/** Limite de uploads por IP na rota do painel (por janela de 1 minuto). */
export const STAFF_UPLOAD_RATE_LIMIT_MAX = 30;

/** Formatos aceitos (normalizados no servidor). */
export const REFERENCE_IMAGE_ALLOWED_FORMATS = ["jpeg", "png", "webp"] as const;

/** MIME types aceitos. */
export const REFERENCE_IMAGE_ALLOWED_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;

/**
 * HEIC/HEIF: NÃO é aceito.
 *
 * O pipeline de validação (`sharp` → `validateAndNormalizeImage`) só conhece
 * JPEG/PNG/WebP e não há conversor de HEIC disponível no projeto. Em vez de
 * aceitar um formato que não sabemos converter, recusamos com mensagem clara.
 */
export const REFERENCE_IMAGE_REJECTED_MIME_MESSAGE =
  "Formato não suportado. Envie a imagem em JPEG, PNG ou WebP (HEIC não é aceito).";
