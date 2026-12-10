import { z } from "zod";
import {
  designDataSchema,
  publicDesignOverridesSchema,
} from "../templates/_design/spec";

/** Modos do CTA (minúsculos, front) ↔ enum Prisma PostMode (maiúsculos). */
export const POST_MODE_MAP = {
  queue: "QUEUE",
  appointments: "APPOINTMENTS",
  both: "BOTH",
} as const;

/** Status (minúsculos, front) ↔ enum Prisma FeedPostStatus (maiúsculos). */
export const POST_STATUS_MAP = {
  draft: "DRAFT",
  scheduled: "SCHEDULED",
  published: "PUBLISHED",
} as const;

export type PostModeInput = keyof typeof POST_MODE_MAP;

export const postModeSchema = z.enum(["queue", "appointments", "both"]);
export const postTypeSchema = z.enum(["haircut", "beard", "announcement"]);
export const postFormatSchema = z.enum(["square", "portrait", "story"]);

/**
 * Campos legados removidos do Design v3.
 *
 * As colunas Prisma (`templateKey`, `paletteKey`, `designOptions`) continuam
 * existindo para leitura/migração dos posts antigos, mas NÃO são mais entrada
 * de create/update. `priceSplit` nunca chegou a ser coluna: era só payload.
 */
export const LEGACY_POST_FIELDS = [
  "templateKey",
  "paletteKey",
  "designOptions",
  "priceSplit",
] as const;

/**
 * Campo legado rejeitado com erro de validação (HTTP 400 no error handler).
 *
 * `z.never().optional()` aceita a AUSÊNCIA da chave e reprova qualquer
 * valor enviado — o payload legado não é ignorado em silêncio.
 */
function removedLegacyField(field: (typeof LEGACY_POST_FIELDS)[number]) {
  return z
    .never({
      invalid_type_error: `O campo legado "${field}" foi removido; use o editor de Design v3.`,
    })
    .optional();
}

/**
 * Primeiro campo legado presente no payload (topo), ou `null`.
 *
 * Usado pelas rotas (antes do AJV) e pelo controller (antes do Zod) para
 * responder 400 com mensagem explícita em vez de descartar o campo em silêncio.
 */
export function legacyPostField(payload: unknown): string | null {
  if (
    typeof payload !== "object" ||
    payload === null ||
    Array.isArray(payload)
  ) {
    return null;
  }
  const record = payload as Record<string, unknown>;
  for (const field of LEGACY_POST_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(record, field)) return field;
  }
  return null;
}

// ─── Design v3 ──────────────────────────────────────────────────────────────
/** `designKey` do catálogo (mesmo regex do `designSpecSchema.key`). */
export const designKeySchema = z.string().regex(/^[a-z0-9-]{3,64}$/, "Design inválido");
/** Versão imutável do design (posts preservam a versão em que nasceram). */
export const designVersionSchema = z.number().int().min(1).max(9999);

/**
 * `GET /posts/designs` — o segmento é lido NO SERVIDOR (a query só traz o
 * salão); o cliente não escolhe o segmento nem a lista de designs.
 */
export const listDesignsQuerySchema = z.object({
  barbershopId: z.string().uuid(),
});

/**
 * `POST /posts/designs/preview` — prévia 540 + `warnings[]`. `.strict()`:
 * chave desconhecida = 400 (contrato do DesignOverrides também é strict).
 */
export const designPreviewBodySchema = z
  .object({
    barbershopId: z.string().uuid(),
    designKey: designKeySchema,
    designVersion: designVersionSchema.optional(),
    format: postFormatSchema.optional(),
    overrides: publicDesignOverridesSchema.optional(),
    /** Conteúdo do flyer (textos do dono, foto, logo…). */
    data: designDataSchema.optional(),
  })
  .strict();


/** status "draft" salva rascunho; "scheduled" exige scheduledFor futuro. */
export const createPostSchema = z.object({
  barbershopId: z.string().uuid(),
  type: postTypeSchema,
  title: z.string().max(200).optional().nullable(),
  content: z.string().max(5000).optional().default(""),
  videoUrl: z.string().url().max(500).refine(url => new URL(url).protocol === "https:", "Use um vídeo enviado pela plataforma").optional().nullable(),
  ctaText: z.string().max(120).optional().nullable(),
  format: postFormatSchema.optional(),
  primaryMediaId: z.string().uuid().optional().nullable(),
  secondaryMediaId: z.string().uuid().optional().nullable(),
  postMode: postModeSchema.optional().default("both"),
  scheduledFor: z.string().datetime().optional().nullable(),
  status: z.enum(["draft"]).optional(),
  /** Design v3: chave, versão, estilo e conteúdo são opcionais. */
  designKey: designKeySchema.optional(),
  designVersion: designVersionSchema.optional(),
  designOverrides: publicDesignOverridesSchema.optional(),
  /** Conteúdo do dono usado na arte final (persistido com o post). */
  designContent: designDataSchema.optional(),
  // Contrato legado removido: presença é erro (400), não é ignorada.
  templateKey: removedLegacyField("templateKey"),
  paletteKey: removedLegacyField("paletteKey"),
  designOptions: removedLegacyField("designOptions"),
  priceSplit: removedLegacyField("priceSplit"),
});

/** Edição de conteúdo/mídia/visual. Transições de status ficam nas rotas de ação. */
export const updatePostSchema = z.object({
  title: z.string().max(200).optional().nullable(),
  ctaText: z.string().max(120).optional().nullable(),
  content: z.string().max(5000).optional(),
  videoUrl: z.string().url().max(500).refine(url => new URL(url).protocol === "https:", "Use um vídeo enviado pela plataforma").optional().nullable(),
  postMode: postModeSchema.optional(),
  format: postFormatSchema.optional(),
  primaryMediaId: z.string().uuid().optional().nullable(),
  secondaryMediaId: z.string().uuid().optional().nullable(),
  /** Design v3: trocar design preserva a versão salva. */
  designKey: designKeySchema.optional(),
  designVersion: designVersionSchema.optional(),
  designOverrides: publicDesignOverridesSchema.optional(),
  /** Conteúdo do dono usado na arte final (persistido com o post). */
  designContent: designDataSchema.optional(),
  // Contrato legado removido: presença é erro (400), não é ignorada.
  templateKey: removedLegacyField("templateKey"),
  paletteKey: removedLegacyField("paletteKey"),
  designOptions: removedLegacyField("designOptions"),
  priceSplit: removedLegacyField("priceSplit"),
});

export const schedulePostSchema = z.object({
  scheduledFor: z.string().datetime(),
});

export const listPostsQuerySchema = z.object({
  barbershopId: z.string().uuid(),
  status: z.enum(["draft", "scheduled", "published"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(12),
});

export const listScheduledQuerySchema = z.object({
  barbershopId: z.string().uuid(),
});

export const getConfigQuerySchema = z.object({
  barbershopId: z.string().uuid(),
});

export const saveConfigBodySchema = z.object({
  barbershopId: z.string().uuid(),
  autoPostEnabled: z.boolean(),
});

export const postParamsSchema = z.object({
  id: z.string().uuid(),
});

/** Biblioteca de mídia: filtro da listagem e toggle da galeria pública. */
export const listMediaQuerySchema = z.object({
  barbershopId: z.string().uuid(),
  inGallery: z.enum(["true", "false"]).optional(),
});

/** Texto opcional: vazio vira null (remove o valor salvo). */
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Máximo de ${max} caracteres.`)
    .nullable()
    .optional()
    .transform(value => (value === '' ? null : value));

/**
 * Preço em centavos (JSON): inteiro 0–100.000.000.
 *
 * `null` limpa o valor salvo; a ausência da chave mantém o que já existe.
 * Mensagens em PT-BR: o 400 precisa ser compreensível sem tradução.
 */
export const priceCentsSchema = z
  .number({ invalid_type_error: "Preço inválido." })
  .int({ message: "Preço inválido." })
  .min(0, { message: "Preço não pode ser negativo." })
  .max(100_000_000, { message: "Preço muito alto." })
  .nullable()
  .optional();

/**
 * Preço em centavos vindo do multipart do upload: o valor chega como STRING
 * (e vazio significa "não informado" — o front só anexa quando há valor).
 */
const multipartPriceCentsSchema = z.preprocess(
  value => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z
    .coerce.number({ invalid_type_error: "Preço inválido." })
    .int({ message: "Preço inválido." })
    .min(0, { message: "Preço não pode ser negativo." })
    .max(100_000_000, { message: "Preço muito alto." })
    .optional()
);

export const updateMediaBodySchema = z.object({
  inGallery: z.boolean().optional(),
  /** Nome do serviço/título da foto (opcional). */
  title: optionalText(120),
  /** Preço em centavos (opcional). */
  priceCents: priceCentsSchema,
});

/**
 * Campos do multipart de `POST /posts/media/:barbershopId`.
 *
 * O Fastify só expõe os fields que chegam ANTES do arquivo no stream — o
 * front monta o `FormData` nessa ordem. `inGallery` ausente mantém o
 * comportamento legado (entra na galeria).
 */
export const uploadMediaFieldsSchema = z.object({
  inGallery: z.enum(["true", "false"]).optional(),
  title: optionalText(120),
  priceCents: multipartPriceCentsSchema,
});

/** Mensagem PT-BR do primeiro problema de validação (400 amigável). */
export function firstZodMessage(error: z.ZodError, fallback = "Dados inválidos."): string {
  return error.issues[0]?.message ?? fallback;
}