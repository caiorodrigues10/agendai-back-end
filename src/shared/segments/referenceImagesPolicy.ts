import type { BusinessSegment } from "@prisma/client";
import { AppError } from "@/shared/errors/AppError";
import { SEGMENT_CONFIGS } from "./index";

/**
 * Política de IMAGENS DE REFERÊNCIA por segmento.
 *
 * Um único arquivo decide, para os **23** segmentos do enum `BusinessSegment`,
 * se o salão aceita imagens de referência no agendamento (unha, cabelo, pet,
 * veículo, foto do problema…) e qual é o RÓTULO exibido ao cliente.
 *
 * Regras do produto (decididas):
 *  - **ON por padrão** nos segmentos em que a referência visual faz sentido
 *    (manicure, cabelo, barbearia, tatuagem, estética/spa, fotografia,
 *    assistência técnica, veterinária, petshop, lava jato);
 *  - **OFF** nos segmentos sensíveis (jurídico, saúde) e nos que não se
 *    encaixam — nesses a UI não renderiza nada (sem espaço reservado) e a API
 *    recusa com **403 `REFERENCE_IMAGES_NOT_AVAILABLE`**;
 *  - o dono pode **ligar/desligar** por salão (`Barbershop.referenceImagesEnabled`).
 *    `null` = herda o padrão do segmento; `true`/`false` = decisão explícita.
 *  - ** sempre opcional** para o cliente: não existe "obrigatório".
 *
 * O texto do rótulo usa o nome do segmento (`SEGMENT_CONFIGS[segment].labels.segmentLabel`)
 * — nada de rótulo genérico inventado ("Imagens") para todos.
 *
 * O front NÃO duplica esta tabela: o backend expõe o rótulo e os limites por
 * endpoint (`GET /barbershops/:id/reference-images/config`), então a UI e a API
 * decidem sempre pelo mesmo lugar.
 */

/** Código de erro devolvido quando o segmento (ou o salão) não aceita referências. */
export const REFERENCE_IMAGES_NOT_AVAILABLE_CODE = "REFERENCE_IMAGES_NOT_AVAILABLE";

/** Limites do módulo — fonte única (API + front + testes + docs). */
export const REFERENCE_IMAGES_LIMITS = {
  /** Máximo de imagens por agendamento. */
  maxImages: 5,
  /** Máximo de bytes por imagem (5 MB — mesmo teto do `secureImageLoader`). */
  maxBytes: 5 * 1024 * 1024,
  /** Formatos aceitos (HEIC não entra: não há conversão no pipeline). */
  allowedFormats: ["jpeg", "png", "webp"] as const,
  /** MIME types correspondentes. */
  allowedMimeTypes: ["image/jpeg", "image/png", "image/webp"] as const,
  /** Legenda opcional por imagem. */
  maxCaptionLength: 140,
  /** Dimensão máxima (px) por lado. */
  maxDimension: 6000,
  /** TTL da URL assinada de leitura (segundos). */
  signedUrlTtlSeconds: 300,
} as const;

/** Aviso curto de consentimento exibido no formulário do cliente. */
export const REFERENCE_IMAGES_PRIVACY_NOTICE =
  "As imagens são vistas só pelo salão e apagadas depois do atendimento.";

/** Política de um segmento: ligado por padrão? + rótulo exibido ao cliente. */
export interface ReferenceImagesSegmentPolicy {
  /** O segmento aceita imagens de referência? */
  enabled: boolean;
  /** Rótulo do bloco no formulário do cliente (derivado do rótulo do segmento). */
  label: string;
  /** Motivo da recusa — só para o log do servidor (nunca exposto ao cliente). */
  reason?: string;
}

/**
 * Tabela ÚNICA dos 23 segmentos.
 *
 * - `ON`  → o bloco "Referências" aparece (se o dono não desligou).
 * - `OFF` → nada é renderizado e a API recusa (403 `REFERENCE_IMAGES_NOT_AVAILABLE`).
 */
export const REFERENCE_IMAGES_SEGMENT_POLICY: Record<
  BusinessSegment,
  ReferenceImagesSegmentPolicy
> = {
  // ─── Beleza e cabelo ───────────────────────────────────────────────────────
  BARBERSHOP: {
    enabled: true,
    label: "Foto do corte que você quer",
  },
  HAIR_SALON: {
    enabled: true,
    label: "Fotos do cabelo que você gosta",
  },
  NAIL_STUDIO: {
    enabled: true,
    label: "Referências de unha",
  },
  LASH_BROW_STUDIO: {
    enabled: true,
    label: "Fotos de cílios e sobrancelhas",
  },
  BEAUTY_STUDIO: {
    enabled: true,
    label: "Fotos do resultado que você quer",
  },
  AESTHETICS: {
    enabled: true,
    label: "Fotos do procedimento que você quer",
  },
  SPA: {
    enabled: true,
    label: "Fotos do massagem que você prefere",
  },
  MAKEUP_STUDIO: {
    enabled: true,
    label: "Fotos da maquiagem e do penteado",
  },

  // ─── Pet ──────────────────────────────────────────────────────────────────
  PETSHOP: {
    enabled: true,
    label: "Foto do seu pet",
  },
  VETERINARY: {
    enabled: true,
    label: "Foto do pet e do problema",
  },

  // ─── Automotivo ───────────────────────────────────────────────────────────
  CAR_WASH: {
    enabled: true,
    label: "Foto do estado do veículo",
  },
  AUTO_REPAIR: {
    enabled: false,
    label: "Referências",
    reason: "Oficina não recebe imagens de referência no agendamento",
  },

  // ─── Serviços ─────────────────────────────────────────────────────────────
  PHOTO_STUDIO: {
    enabled: true,
    label: "Fotos de referência de estilo",
  },
  TATTOO_PIERCING: {
    enabled: true,
    label: "Fotos da tatuagem e do piercing",
  },
  TECH_SUPPORT: {
    enabled: true,
    label: "Foto do problema ou do equipamento",
  },
  COACHING: {
    enabled: false,
    label: "Referências",
    reason: "Consultoria não recebe imagens de referência no agendamento",
  },
  PRIVATE_CLASSES: {
    enabled: false,
    label: "Referências",
    reason: "Aulas particulares não recebem imagens de referência no agendamento",
  },
  HOME_SERVICES: {
    enabled: false,
    label: "Referências",
    reason: "Serviços domiciliares não recebem imagens de referência no agendamento",
  },

  // ─── Saúde e jurídico (sensíveis) ─────────────────────────────────────────
  PHYSIOTHERAPY: {
    enabled: false,
    label: "Referências",
    reason: "Segmento de saúde: imagens de referência não são permitidas",
  },
  NUTRITION: {
    enabled: false,
    label: "Referências",
    reason: "Segmento de saúde: imagens de referência não são permitidas",
  },
  PSYCHOTHERAPY: {
    enabled: false,
    label: "Referências",
    reason: "Segmento de saúde: imagens de referência não são permitidas",
  },
  LAW_FIRM: {
    enabled: false,
    label: "Referências",
    reason: "Segmento jurídico: imagens de referência não são permitidas",
  },

  // ─── Genérico ─────────────────────────────────────────────────────────────
  OTHER: {
    enabled: false,
    label: "Referências",
    reason: "Segmento genérico: o dono precisa ligar o recurso nas configurações",
  },
};

/** Política do segmento (fallback seguro = OFF quando o segmento é desconhecido). */
export function getReferenceImagesPolicy(
  segment: BusinessSegment | null | undefined
): ReferenceImagesSegmentPolicy {
  if (!segment) {
    return {
      enabled: false,
      label: "Referências",
      reason: "Segmento desconhecido",
    };
  }
  return (
    REFERENCE_IMAGES_SEGMENT_POLICY[segment] ?? {
      enabled: false,
      label: "Referências",
      reason: "Segmento sem política definida",
    }
  );
}

/** O segmento aceita imagens de referência? */
export function isReferenceImagesAvailableForSegment(
  segment: BusinessSegment | null | undefined
): boolean {
  return getReferenceImagesPolicy(segment).enabled;
}

/**
 * O salão aceita imagens de referência?
 *
 * `shopSetting === null` → herda o padrão do segmento.
 * `shopSetting === true/false` → decisão explícita do dono.
 */
export function resolveReferenceImagesEnabled(
  segment: BusinessSegment | null | undefined,
  shopSetting: boolean | null | undefined
): boolean {
  if (shopSetting === true) return true;
  if (shopSetting === false) return false;
  return isReferenceImagesAvailableForSegment(segment);
}

/**
 * Garante que o salão/segmento aceita imagens de referência.
 * Lança **403 `REFERENCE_IMAGES_NOT_AVAILABLE`** quando não aceita.
 */
export function assertReferenceImagesAvailable(
  segment: BusinessSegment | null | undefined,
  shopSetting: boolean | null | undefined
): void {
  if (resolveReferenceImagesEnabled(segment, shopSetting)) return;
  const policy = getReferenceImagesPolicy(segment);
  throw new AppError(
    "Este estabelecimento não recebe imagens de referência",
    403,
    undefined,
    REFERENCE_IMAGES_NOT_AVAILABLE_CODE
  );
}

/** Rótulo do bloco para o segmento (usado na UI e na resposta da API). */
export function referenceImagesLabel(
  segment: BusinessSegment | null | undefined
): string {
  return getReferenceImagesPolicy(segment).label;
}

/** Rótulo do segmento (para garantir que o texto não é genérico). */
export function referenceImagesSegmentLabel(
  segment: BusinessSegment | null | undefined
): string {
  if (!segment) return "";
  return SEGMENT_CONFIGS[segment]?.labels.segmentLabel ?? "";
}

/**
 * Configuração pública do recurso — o que o front recebe e usa para
 * decidir se renderiza o bloco (e com que rótulo/limites).
 *
 * É a MESMA estrutura devolvida pela API, então o front não duplica a
 * tabela de 23 segmentos: ele só consome o que o backend decidiu.
 */
export interface ReferenceImagesConfig {
  /** O salão aceita imagens de referência agora? */
  enabled: boolean;
  /**
   * O SEGMENTO aceita imagens de referência (independente da chave do dono)?
   *
   * `false` = segmento sensível/sem fit → a UI esconde o bloco e **não mostra
   * o toggle** do dono (a API recusaria o `PATCH /settings` com 403).
   */
  segmentAvailable: boolean;
  /**
   * Chave do dono em estado bruto: `null` = herda o padrão do segmento,
   * `true`/`false` = decisão explícita.
   */
  ownerEnabled: boolean | null;
  /** Rótulo do bloco no formulário do cliente (derivado do segmento). */
  label: string;
  /** Rótulo do segmento do salão (ex.: "Manicure e nails"). */
  segmentLabel: string;
  /** Máximo de imagens por agendamento. */
  maxImages: number;
  /** Máximo de bytes por imagem. */
  maxBytes: number;
  /** MIME types aceitos. */
  allowedMimeTypes: string[];
  /** Formatos normalizados aceitos. */
  allowedFormats: string[];
  /** Máximo da legenda (caracteres). */
  maxCaptionLength: number;
  /** Dimensão máxima por lado (px). */
  maxDimension: number;
  /** Aviso curto de consentimento (texto fixo). */
  privacyNotice: string;
  /** HEIC é aceito? (hoje não — não há conversão no pipeline). */
  heicSupported: boolean;
}

/** Monta a configuração pública a partir do segmento + chave do dono. */
export function buildReferenceImagesConfig(
  segment: BusinessSegment | null | undefined,
  shopSetting: boolean | null | undefined
): ReferenceImagesConfig {
  const policy = getReferenceImagesPolicy(segment);
  return {
    enabled: resolveReferenceImagesEnabled(segment, shopSetting),
    segmentAvailable: policy.enabled,
    ownerEnabled: shopSetting === undefined ? null : shopSetting,
    label: policy.label,
    segmentLabel: referenceImagesSegmentLabel(segment),
    maxImages: REFERENCE_IMAGES_LIMITS.maxImages,
    maxBytes: REFERENCE_IMAGES_LIMITS.maxBytes,
    allowedMimeTypes: [...REFERENCE_IMAGES_LIMITS.allowedMimeTypes],
    allowedFormats: [...REFERENCE_IMAGES_LIMITS.allowedFormats],
    maxCaptionLength: REFERENCE_IMAGES_LIMITS.maxCaptionLength,
    maxDimension: REFERENCE_IMAGES_LIMITS.maxDimension,
    privacyNotice: REFERENCE_IMAGES_PRIVACY_NOTICE,
    heicSupported: false,
  };
}
