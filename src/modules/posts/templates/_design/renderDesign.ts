/**
 * buildDesignSpec — entrada única do motor p/ designs v3 (POST_DESIGN_V3).
 *
 * Pipeline em 2 passos (medição → render):
 *  1. `resolveDesign` puro com scrim padrão → devolve `meta.photo` +
 *     `meta.textZone` (zona do texto sobre a foto);
 *  2. `measurePhotoZone` (sharp.stats na zona) → `scrimOpacity` calibrado →
 *     `resolveDesign` de novo com a medição → camadas finais.
 * Se a medição falhar (foto ausente/inválida), o scrim padrão 0,45 segura —
 * o render nunca quebra por medição.
 *
 * O `RenderSpec.cacheKey` monta `designKey|version|formato|overrides|dados`
 * (JSON estável, chaves ordenadas) — é a chave do LRU de prévia do motor.
 */
import { renderPostSpec, type PostSpecResult } from "@/shared/infra/worker/postRenderPool";
import {
  loadSecureExternalImage,
  safeImageHost,
  secureImageFailureReason,
} from "@/shared/services/secureImageLoader";
import { getModuleLogger } from "@/shared/utils/logger";
import type { RenderSpec } from "../_engine/types";
import { measurePhotoZone } from "./contrast";
import { findDesign } from "./catalog";
import { minimizeDesignData } from "./contentPolicy";
import { resolveDesign } from "./resolve";
import { getSkin } from "./skins";
import type {
  DesignData,
  DesignFormat,
  DesignOverrides,
  DesignSegment,
  DesignSpec,
} from "./spec";
import { DESIGN_FORMAT_DIMS } from "./spec";
import type { DesignWarning } from "./types";

const logger = getModuleLogger("posts:design");

export type DesignRenderInput = {
  designKey: string;
  /** Versão salva no post; ausente = versão mais recente do catálogo. */
  designVersion?: number;
  segment: DesignSegment;
  overrides?: DesignOverrides | null;
  data?: DesignData | null;
  format?: DesignFormat;
  /** Prévia 540 (jpeg q78) em vez da arte final. */
  preview?: boolean;
  /** Gate do config do segmento (remove blocos comerciais no servidor). */
  advertisingRestricted?: boolean;
  /** Largura da prévia (padrão 540; thumbnails estáticas usam 320). */
  previewWidth?: number;
};

export type DesignRenderOutput = {
  spec: RenderSpec;
  warnings: DesignWarning[];
  /** Sugestões do design não aceitas pelo dono (placeholder no editor). */
  suggestions: Record<string, string>;
};

/**
 * Converte uma logo remota oficial em data-URI antes do satori.
 *
 * Host fora da allowlist ou falha de carga nunca quebram o render: o layout
 * degrada para o monograma do nome. O log estruturado carrega apenas o host e
 * o motivo — nunca a URL completa.
 */
async function materializeLogoSource(source: string | null | undefined): Promise<string | null> {
  if (!source) return null;
  if (source.startsWith("data:")) return source;
  try {
    const result = await loadSecureExternalImage(source);
    return `data:${result.mimeType};base64,${result.buffer.toString("base64")}`;
  } catch (error) {
    // Uma URL não permitida/inválida nunca chega ao `<img>` do satori. O
    // layout pode degradar para o monograma, sem fazer fetch inseguro.
    logger.warn(
      {
        source: "design-logo",
        host: safeImageHost(source),
        reason: secureImageFailureReason(error),
      },
      "Logo do design não pôde ser carregada; render seguirá sem logo",
    );
    return null;
  }
}

/**
 * Materializa logos remotas e preserva a semântica de null explícito.
 * Fotos continuam sendo carregadas pela camada photo do motor; este passo
 * existe porque o satori resolveria `<img src="https://...">` por conta própria.
 */
async function materializeLogos(
  data: DesignData,
  overrides: DesignOverrides | null,
): Promise<{ data: DesignData; overrides: DesignOverrides | null }> {
  const nextData = { ...data };
  if (Object.prototype.hasOwnProperty.call(data, "logoUrl")) {
    nextData.logoUrl = await materializeLogoSource(data.logoUrl);
  }

  if (!overrides?.logo) return { data: nextData, overrides };
  const nextOverrides: DesignOverrides = {
    ...overrides,
    logo: {
      ...overrides.logo,
      ...(overrides.logo.src !== undefined
        ? { src: await materializeLogoSource(overrides.logo.src) }
        : {}),
    },
  };
  return { data: nextData, overrides: nextOverrides };
}

/** JSON estável (chaves ordenadas) p/ a chave de cache não variar por ordem. */
function stableJson(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(",")}}`;
}

/** Monta o `RenderSpec` (resolve 2 passos) sem renderizar — p/ testes/preview. */
export async function buildDesignSpec(input: DesignRenderInput): Promise<DesignRenderOutput> {
  const design = findDesign(input.designKey, input.designVersion);
  if (!design) {
    throw new Error(`Design desconhecido: ${input.designKey}${input.designVersion ? `@${input.designVersion}` : ""}`);
  }
  return buildDesignSpecFromDesign(design, input);
}

/**
 * Renderiza uma spec diretamente, sem lookup no catálogo publicado. O QA e
 * os geradores de revisão usam esta entrada para validar um candidato antes
 * da sua eventual publicação.
 */
export async function buildDesignSpecFromDesign(
  design: DesignSpec,
  input: DesignRenderInput,
): Promise<DesignRenderOutput> {
  const format: DesignFormat = input.format ?? "portrait";
  const skin = getSkin(input.segment);
  const advertisingRestricted = input.advertisingRestricted === true;
  // A minimização precede o resolve e a chave de cache: preço/promoção/
  // validade de um segmento restrito nunca chegam ao pipeline nem ao cache.
  const minimizedData = minimizeDesignData(input.data, advertisingRestricted);
  const { data, overrides } = await materializeLogos(
    minimizedData,
    input.overrides ?? null
  );

  // Passo 1: resolve com scrim padrão para descobrir a zona de texto.
  const first = resolveDesign({
    design,
    skin,
    overrides,
    data,
    format,
    photoZone: null,
    advertisingRestricted,
  });

  // Passo 2: medir a luminância da zona sobre a foto e calibrar o scrim.
  let photoZone = null;
  if (first.meta.photo) {
    photoZone = await measurePhotoZone(
      first.meta.photo.src,
      first.meta.photo.rect,
      first.meta.photo.textZone,
      first.meta.photo.focal
    );
  }
  const resolved = resolveDesign({
    design,
    skin,
    overrides,
    data,
    format,
    photoZone,
    advertisingRestricted,
  });

  const { w, h } = DESIGN_FORMAT_DIMS[format];
  const cacheKey = [
    `designKey=${design.key}`,
    `version=${design.version}`,
    `format=${format}`,
    `advertisingRestricted=${advertisingRestricted ? "1" : "0"}`,
    `overrides=${stableJson(overrides)}`,
    `data=${stableJson(data)}`,
  ].join("|");

  const spec: RenderSpec = {
    width: w,
    height: h,
    bg: resolved.meta.bg,
    layers: resolved.layers,
    fontFamilies: resolved.meta.fontFamilies.length ? resolved.meta.fontFamilies : undefined,
    cacheKey,
    ...(input.preview ? { preview: true, previewWidth: input.previewWidth ?? 540 } : {}),
  };

  return { spec, warnings: resolved.warnings, suggestions: resolved.meta.suggestions };
}

/** Resolve + render via pool worker (mesmo caminho do price-split). */
export async function renderDesign(
  input: DesignRenderInput
): Promise<DesignRenderOutput & { result: PostSpecResult }> {
  const built = await buildDesignSpec(input);
  const result = await renderPostSpec(built.spec);
  return { ...built, result };
}
