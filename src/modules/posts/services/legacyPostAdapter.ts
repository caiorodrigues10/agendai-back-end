import type { BusinessSegment } from "@prisma/client";
import { isAdvertisingRestricted } from "@/shared/segments/advertising";
import { defaultDesignForSegment, findDesign, findDesignIdentity } from "../templates/_design/catalog";
import { minimizeDesignData } from "../templates/_design/contentPolicy";
import {
  designDataSchema,
  type DesignData,
  type DesignSegment,
} from "../templates/_design/spec";

/** Campos legados necessários para adaptar um post sem `designKey`. */
export type LegacyPostAdapterInput = {
  title?: string | null;
  ctaText?: string | null;
  designOptions?: unknown;
  designContent?: unknown;
  designKey?: string | null;
  designVersion?: number | null;
  /**
   * O segmento é obrigatório para escolher uma família sintética. Ele pode
   * faltar em respostas parciais/antigas; nesse caso a adaptação degrada
   * para o conteúdo normalizado, sem inventar chave incompatible.
   */
  barbershop?: {
    businessSegment: BusinessSegment;
    name?: string | null;
    whatsapp?: string | null;
  };
};

export type AdaptedPostDesign = {
  designKey?: string;
  designVersion?: number;
  designContent?: DesignData;
};

type LegacyPriceItem = {
  name?: unknown;
  price?: unknown;
};

type LegacyPriceSplit = {
  items?: unknown;
  businessName?: unknown;
  whatsapp?: unknown;
  instagram?: unknown;
};

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function readLegacyPriceSplit(designOptions: unknown): LegacyPriceSplit | undefined {
  const options = asRecord(designOptions);
  const priceSplit = asRecord(options?.priceSplit);
  return priceSplit as LegacyPriceSplit | undefined;
}

function optionalText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim();
  return normalized || undefined;
}

/** Texto legado limitado ao mesmo teto do contrato Design v3. */
function boundedOptionalText(value: unknown, maxLength: number): string | undefined {
  const text = optionalText(value);
  return text ? text.slice(0, maxLength) : undefined;
}

function boundedNullableText(
  value: unknown,
  maxLength: number
): string | null | undefined {
  if (value === null) return null;
  return boundedOptionalText(value, maxLength);
}

/** Preço legado (`45`, `"45"`, `"45,90"`) → número ou null. */
function normalizeLegacyPrice(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) && value >= 0 && value <= 1_000_000 ? value : null;
  }
  if (typeof value !== "string") return null;
  const parsed = Number(value.replace(",", ".").trim());
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= 1_000_000 ? parsed : null;
}

function normalizeLegacyServices(priceSplit: LegacyPriceSplit | undefined) {
  if (!Array.isArray(priceSplit?.items)) return undefined;
  const services = priceSplit.items
    .slice(0, 8)
    .map((item) => {
      const row = asRecord(item) as LegacyPriceItem | undefined;
      const name = optionalText(row?.name)?.slice(0, 80);
      if (!name) return undefined;
      return {
        name,
        price: normalizeLegacyPrice(row?.price),
      };
    })
    .filter((item): item is { name: string; price: number | null } => item !== undefined);
  return services.length ? services : undefined;
}

function normalizeLegacyFocal(designOptions: unknown) {
  const options = asRecord(designOptions);
  const x = options?.focalX;
  const y = options?.focalY;
  if (
    typeof x !== "number" ||
    typeof y !== "number" ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    x < 0 ||
    x > 100 ||
    y < 0 ||
    y > 100
  ) {
    return undefined;
  }
  return { x: x / 100, y: y / 100 };
}

/**
 * Converte os campos legados em `DesignData` sem alterar a linha persistida.
 *
 * Mapeamentos: `title → headline`, `ctaText → cta`, foco 0..100 → 0..1 e
 * `designOptions.priceSplit.items[] → services[]`. O conteúdo Design v3 já
 * gravado tem precedência como base, mas título/CTA e serviços legados ainda
 * preenchem campos ausentes.
 */
export function normalizeLegacyDesignContent(input: LegacyPostAdapterInput): DesignData | undefined {
  const parsedBase = designDataSchema.safeParse(input.designContent);
  const merged: Record<string, unknown> = parsedBase.success ? { ...parsedBase.data } : {};
  const hasPersisted = (field: keyof DesignData): boolean =>
    Object.prototype.hasOwnProperty.call(merged, field) && merged[field] !== undefined;

  const headline = boundedOptionalText(input.title, 200);
  if (headline && !hasPersisted("headline")) merged.headline = headline;

  const cta = boundedOptionalText(input.ctaText, 60);
  if (cta && !hasPersisted("cta")) merged.cta = cta;

  const priceSplit = readLegacyPriceSplit(input.designOptions);
  const services = normalizeLegacyServices(priceSplit);
  if (services && !hasPersisted("services")) merged.services = services;

  const focal = normalizeLegacyFocal(input.designOptions);
  if (focal && !hasPersisted("focal")) merged.focal = focal;

  if (!hasPersisted("businessName")) {
    const businessName =
      boundedOptionalText(priceSplit?.businessName, 120) ??
      boundedOptionalText(input.barbershop?.name, 120);
    if (businessName) merged.businessName = businessName;
  }

  if (!hasPersisted("whatsapp")) {
    const whatsapp = boundedNullableText(priceSplit?.whatsapp, 20);
    if (whatsapp !== undefined) {
      merged.whatsapp = whatsapp;
    } else {
      const shopWhatsapp = boundedNullableText(input.barbershop?.whatsapp, 20);
      if (shopWhatsapp !== undefined) merged.whatsapp = shopWhatsapp;
    }
  }

  if (!hasPersisted("instagram")) {
    const instagram = boundedNullableText(priceSplit?.instagram, 40);
    if (instagram !== undefined) merged.instagram = instagram;
  }

  const parsed = designDataSchema.safeParse(merged);
  return parsed.success && Object.keys(parsed.data).length > 0 ? parsed.data : undefined;
}

/**
 * Visão Design v3 de um post.
 *
 * - Post já Design v3: chave/versão/conteúdo persistidos são preservados.
 * - Post legado: recebe uma família `active` válida do segmento e conteúdo
 *   normalizado. A adaptação é somente de leitura; a persistência acontece
 *   quando o dono salva o post pelo editor novo.
 */
export function adaptPostDesign(input: LegacyPostAdapterInput): AdaptedPostDesign {
  const shop = input.barbershop;
  const advertisingRestricted = shop
    ? isAdvertisingRestricted(shop.businessSegment)
    : false;

  const persistedDesign = input.designKey
    ? input.designVersion != null
      ? findDesignIdentity(input.designKey, input.designVersion)
      : findDesign(input.designKey) ?? findDesignIdentity(input.designKey)
    : undefined;
  const segment = shop?.businessSegment as DesignSegment | undefined;
  const defaultDesign = shop && segment
    ? defaultDesignForSegment(segment, { advertisingRestricted })
    : undefined;

  if (input.designKey && persistedDesign) {
    const parsedContent = designDataSchema.safeParse(input.designContent);
    return {
      designKey: input.designKey,
      designVersion: persistedDesign.version,
      designContent: parsedContent.success
        ? minimizeDesignData(parsedContent.data, advertisingRestricted)
        : undefined,
    };
  }

  // Uma identidade salva que saiu do catálogo não pode ser enviada de volta
  // ao editor: ele não a encontra no catálogo público. A visão de leitura usa
  // uma família active válida do segmento, mas a persistência continua
  // intacta até o dono salvar o post pelo Design v3.
  const normalizedContent = normalizeLegacyDesignContent(input);

  return {
    designKey: defaultDesign?.key,
    designVersion: defaultDesign?.version,
    designContent: normalizedContent
      ? minimizeDesignData(normalizedContent, advertisingRestricted)
      : undefined,
  };
}
