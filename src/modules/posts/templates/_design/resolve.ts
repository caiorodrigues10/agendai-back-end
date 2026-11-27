/**
 * resolveDesign — função pura: (design, pele, overrides, dados, formato)
 * ⇒ { layers, warnings, meta }.
 *
 * Responsabilidades:
 *  1. mesclar paleta do segmento + `overrides.colors` (hex livre) com **guarda
 *     de contraste**: texto, destaque e texto secundário × fundo/painel ≥4,5
 *     (ajusta a tinta e emite warning);
 *  2. resolver par tipográfico, escala global, alinhamento, visibilidade e
 *     `nudge` por elemento;
 *  3. sanitizar os textos do dono (sanitize.ts) com limite do `editable`,
 *     avisando `text-dropped`/`text-truncated` (nunca tofu, nunca corte mudo);
 *  4. montar só o que existe: bloco sem dado não renderiza e não reserva
 *     espaço (regra de ouro §1.3); `slots` viram `suggestions` (placeholder),
 *     nunca texto no render;
 *  5. escolher a foto (upload do dono → arte de fundo do segmento → nenhuma)
 *     e calibrar o scrim pela luminância da zona do texto (2º passo);
 *  6. devolver `meta.fontFamilies` para o motor carregar só as fontes usadas.
 */
import { accentInkFor, contrastRatio } from "../_engine/tokens";
import { sanitizeText } from "../_engine/sanitize";
import { ensureTextColorAcross, scrimOpacity, type ZoneMean } from "./contrast";
import { FONT_PAIRS } from "./fontPairs";
import { getLayout } from "./layouts";
import { photoRectFor } from "./layouts/kit";
import type { LayoutData } from "./layouts/types";
import type { DesignCtx } from "./primitives/shared";
import type { SegmentSkin } from "./skins";
import { stylePaletteFor } from "./style";
import type {
  DesignData,
  DesignFormat,
  DesignOverrides,
  DesignPromo,
  DesignSpec,
} from "./spec";
import { DESIGN_FORMAT_DIMS } from "./spec";
import type { DesignWarning, ResolveResult } from "./types";

export type ResolveDesignArgs = {
  design: DesignSpec;
  skin: SegmentSkin;
  overrides?: DesignOverrides | null;
  data?: DesignData | null;
  format: DesignFormat;
  /** Média da zona de texto sobre a foto (2º passo); ausente → scrim padrão. */
  photoZone?: ZoneMean | null;
  /**
   * Gate de publicidade lido do config do segmento. Quando true, remoção de
   * promoção, preços/serviços e validade acontece no servidor antes do layout.
   */
  advertisingRestricted?: boolean;
};

/** Limite padrão de caracteres quando o elemento não declara `maxChars`. */
const DEFAULT_MAX: Record<string, number> = {
  businessName: 60,
  headline: 120,
  highlight: 40,
  tagline: 120,
  cta: 40,
  whatsapp: 20,
  instagram: 40,
  address: 120,
  validUntil: 40,
  qr: 300,
};

/** Serviços do dono: nome sanitizado (≤80); preço só em contexto não restrito. */
function sanitizeServices(
  items: DesignData["services"],
  warn: (code: string, message: string, element?: string) => void,
  stripPrices = false,
): LayoutData["services"] {
  if (!items?.length) return [];
  const out: LayoutData["services"] = [];
  for (const item of items.slice(0, 8)) {
    const result = sanitizeText(item.name, 80);
    if (result.dropped.length) {
      warn("text-dropped", `Caracteres sem glifo removidos de um serviço: ${result.dropped.join(" ")}`, "services");
    }
    if (result.truncated) {
      warn("text-truncated", "Nome de serviço truncado no limite de 80 caracteres.", "services");
    }
    if (!result.text.trim()) continue;
    out.push({
      name: result.text,
      price: stripPrices ? null : item.price ?? null,
      ...(item.icon ? { icon: item.icon } : {}),
    });
  }
  return out;
}

/** Promoção do dono: só os campos de texto passam pelo sanitize. */
function sanitizePromo(promo: DesignPromo | undefined): DesignPromo | null {
  if (!promo) return null;
  const clean = (value: string | undefined): string | undefined =>
    value === undefined ? undefined : sanitizeText(value, 40).text;
  return {
    ...promo,
    ...(promo.promoLabel !== undefined ? { promoLabel: clean(promo.promoLabel) } : {}),
    ...(promo.promoUnit !== undefined ? { promoUnit: clean(promo.promoUnit) } : {}),
  };
}

function gradientCss(bg: Extract<DesignOverrides["background"], { kind: "gradient" }>): string {
  const stops = [...bg.stops].sort((a, b) => a.at - b.at);
  const angle = bg.angle ?? 135;
  return `linear-gradient(${angle}deg, ${stops.map((s) => `${s.color} ${Math.round(s.at * 100)}%`).join(", ")})`;
}

/**
 * Escolhe uma das três variantes de stock sem randomizar o render. A mesma
 * chave/formato sempre recebe a mesma arte; designs diferentes da pele
 * distribuem as variantes `-a`, `-b` e `-c`.
 */
export function selectStockFallback(
  base: string | null,
  designKey: string,
  format: DesignFormat
): string | null {
  if (!base) return null;
  const variants = ["a", "b", "c"] as const;
  let hash = 2166136261;
  for (const char of `${designKey}|${format}`) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  const variant = variants[Math.abs(hash) % variants.length]!;
  return base.replace(/-(?:a|b|c)$/, `-${variant}`);
}

export function resolveDesign(args: ResolveDesignArgs): ResolveResult {
  const { design, skin, format } = args;
  const overrides: DesignOverrides = args.overrides ?? {};
  const data: DesignData = args.data ?? {};
  const { w, h } = DESIGN_FORMAT_DIMS[format];
  const warnings: DesignWarning[] = [];
  const warn = (code: string, message: string, element?: string): void => {
    if (!warnings.some((existing) => existing.code === code && existing.element === element)) {
      warnings.push({ code, message, ...(element ? { element } : {}) });
    }
  };

  // ── Paleta (estilo → variant → pele → cores livres) ─────────────────────
  const legacyPalette =
    skin.palettes.find((entry) => entry.id === design.variant.paletteId) ?? skin.palettes[0];
  const styleMode = overrides.style?.palette;
  const palette = styleMode ? stylePaletteFor(skin.segment, styleMode) : legacyPalette;
  const bg = overrides.colors?.bg ?? palette.bg;
  const panel = overrides.colors?.panel ?? palette.panel;
  const accentCheck = ensureTextColorAcross(
    overrides.colors?.accent ?? palette.accent,
    [bg, panel],
    4.5
  );
  const accent = accentCheck.color;
  const muted = palette.muted;
  const accentInk = accentInkFor(accent);
  if (accentCheck.adjusted) {
    warn(
      "accent-contrast",
      `Cor de destaque ajustada para manter contraste AA (4,5:1) com o fundo (ratio ${accentCheck.ratio.toFixed(2)}).`,
      "accent"
    );
  }

  // Guarda de contraste do TEXTO (bloqueante no motor → ajusta + avisa).
  const textCheck = ensureTextColorAcross(
    overrides.colors?.text ?? palette.text,
    [bg, panel],
    4.5
  );
  if (textCheck.adjusted) {
    warn(
      "contrast-text",
      `Cor de texto ajustada para garantir contraste AA (4,5:1) no fundo e no painel (ratio ${textCheck.ratio.toFixed(2)}).`,
      "text"
    );
  }
  const text = textCheck.color;
  const mutedCheck = ensureTextColorAcross(palette.muted, [bg, panel], 4.5);
  if (mutedCheck.adjusted) {
    warn(
      "contrast-muted",
      `Cor secundária ajustada para garantir contraste AA (4,5:1) (ratio ${mutedCheck.ratio.toFixed(2)}).`,
      "muted"
    );
  }
  const safeMuted = mutedCheck.color;
  // Destaque abaixo de 4,5:1 contra o fundo: a cor é ajustada para manter AA.
  const accentRatio = contrastRatio(accent, bg);
  if (accentRatio < 4.5) {
    warn(
      "accent-contrast",
      `Destaque com contraste ${accentRatio.toFixed(2)}:1 abaixo de 4,5:1 — a cor foi ajustada para manter AA.`,
      "accent"
    );
  }

  // ── Tipografia + overrides globais ───────────────────────────────────────
  const pair = FONT_PAIRS[overrides.fontPair ?? design.variant.fontPair];
  const usedFonts = new Set<string>();

  // ── Sanitização dos textos do dono (limite por elemento editável) ────────
  const limitFor = (id: string): number => design.editable[id]?.maxChars ?? DEFAULT_MAX[id] ?? 120;
  const clean = (id: string, raw: string | null | undefined): string => {
    const result = sanitizeText(raw, limitFor(id));
    if (result.dropped.length) {
      warn("text-dropped", `Caracteres sem glifo removidos de "${id}": ${result.dropped.join(" ")}`, id);
    }
    if (result.truncated) {
      warn("text-truncated", `Texto de "${id}" truncado no limite de ${limitFor(id)} caracteres.`, id);
    }
    return result.text;
  };

  const hasOwn = (key: keyof DesignData): boolean =>
    Object.prototype.hasOwnProperty.call(data, key);
  const texts = {
    businessName: clean("businessName", data.businessName),
    headline: clean("headline", data.headline),
    highlight: clean("highlight", data.highlight),
    tagline: clean("tagline", data.tagline),
    cta: clean("cta", data.cta),
    // `null` explícito suprime o fallback; a ausência do campo mantém o
    // contato fornecido no override.
    whatsapp: clean(
      "whatsapp",
      hasOwn("whatsapp") ? data.whatsapp : overrides.contacts?.whatsapp
    ),
    instagram: clean(
      "instagram",
      hasOwn("instagram") ? data.instagram : overrides.contacts?.instagram
    ),
    address: clean(
      "address",
      hasOwn("address") ? data.address : overrides.contacts?.address
    ),
    // A mesma semântica vale para a logo: null explícito não volta ao
    // override nem à logo do salão; a ausência permite o fallback.
    logoUrl:
      data.logoUrl === null
        ? null
        : data.logoUrl !== undefined
          ? data.logoUrl
          : overrides.logo?.src ?? null,
  };

  const restricted = args.advertisingRestricted === true;
  // Em segmentos restritos, nomes/áreas de atuação continuam úteis; somente
  // preço, promoção e validade promocional são removidos.
  const ownerServices = sanitizeServices(data.services, warn, restricted);
  const ownerPromo = restricted ? null : sanitizePromo(data.promo);
  const ownerValidUntil = restricted ? "" : clean("validUntil", data.validUntil);

  // ── Recomposição global (regra 3) ─────────────────────────────────────────
  // Conta somente blocos realmente presentes e visíveis. Com poucos dados,
  // a tipografia cresce e o respiro passa a "airy"; não ficam caixas vazias.
  // `canHide: false` é uma capacidade do design e vence um override que tenta
  // ocultar o elemento.
  const isVisible = (id: string): boolean => {
    if (overrides.visible?.[id] === false && design.editable[id]?.canHide === false) {
      warn("visibility-denied", `O elemento "${id}" não pode ser ocultado.`, id);
      return true;
    }
    return overrides.visible?.[id] !== false;
  };
  const blockCount = [
    Boolean(texts.headline) && isVisible("headline"),
    Boolean(texts.tagline) && isVisible("tagline"),
    Boolean(texts.cta) && isVisible("cta"),
    (Boolean(texts.whatsapp) || Boolean(texts.instagram) || Boolean(texts.address)) && isVisible("contacts"),
    Boolean(texts.businessName || texts.logoUrl) && isVisible("logo"),
    ownerServices.length > 0 && isVisible("services"),
    Boolean(ownerPromo) && isVisible("promo"),
    Boolean(ownerValidUntil) && isVisible("validUntil"),
    Boolean(overrides.qr?.data) && overrides.qr?.enabled !== false && isVisible("qr"),
  ].filter(Boolean).length;
  const recomposeScale = blockCount <= 2 ? 1.18 : blockCount <= 4 ? 1.08 : 1;

  // ── Contexto das primitivas (visibilidade, nudge, fontes usadas) ─────────
  const style = {
    ...(styleMode ? { palette: styleMode } : {}),
    background: {
      ...(overrides.style?.background?.pattern
        ? { pattern: overrides.style.background.pattern }
        : {}),
      ...(overrides.style?.background?.texture
        ? { texture: overrides.style.background.texture }
        : {}),
      intensity: overrides.style?.background?.intensity ?? 35,
    },
    ...(overrides.style?.frame ? { frame: overrides.style.frame } : {}),
    ...(overrides.style?.badge ? { badge: overrides.style.badge } : {}),
    ...(overrides.style?.textEffect ? { textEffect: overrides.style.textEffect } : {}),
    radius: overrides.style?.radius ?? 16,
    spacing: overrides.style?.spacing ?? 1,
  };
  const ctx: DesignCtx = {
    canvas: { w, h },
    format,
    colors: { bg, panel, accent, accentInk, text, muted: safeMuted },
    fonts: { heading: pair.heading, body: pair.body, script: pair.script },
    align: overrides.align ?? "left",
    textScale: (overrides.textScale ?? 1) * recomposeScale,
    style,
    density: blockCount <= 3 ? "airy" : design.variant.density,
    warnings,
    usedFonts,
    visible: isVisible,
    nudge: (id) => overrides.nudge?.[id],
    editable: (id) => design.editable[id],
    warn,
    useFont: (family) => usedFonts.add(family),
  };

  // ── Sugestões do design (placeholder; nunca entram no render) ────────────
  const suggestions: Record<string, string> = {};
  for (const [slotKey, value] of Object.entries(design.slots ?? {})) {
    const filled =
      slotKey === "headline"
        ? Boolean(texts.headline)
        : slotKey === "highlight"
          ? Boolean(texts.highlight)
          : slotKey === "tagline"
            ? Boolean(texts.tagline)
            : slotKey === "cta"
              ? Boolean(texts.cta)
              : false;
    if (!filled && value.trim()) suggestions[slotKey] = value;
  }

  // ── Fundo e foto ──────────────────────────────────────────────────────────
  const background = overrides.background;
  const gradientLayer =
    background?.kind === "gradient"
      ? {
          kind: "vector" as const,
          node: {
            type: "div",
            props: {
              style: { position: "absolute" as const, width: w, height: h, background: gradientCss(background) },
              children: [],
            },
          },
        }
      : null;

  const layout = getLayout(design.layoutId);
  const declaredTreatment = design.variant.photoTreatment;
  // Foto do dono (upload) vence. No modo `optional`, a família fica
  // procedural sem foto; com foto, usa o tratamento declarado pela própria
  // família. As famílias legadas mantêm o fallback de stock determinístico.
  const ownerPhoto: string | null =
    background?.kind === "photo" ? background.url : (data.photoUrl ?? null);
  const treatment: Exclude<typeof declaredTreatment, "optional"> =
    declaredTreatment === "optional"
      ? ownerPhoto
        ? layout.optionalPhotoTreatment ?? "cutout"
        : "none"
      : declaredTreatment;
  const useFallback =
    declaredTreatment !== "none" && declaredTreatment !== "optional" && !ownerPhoto;
  const stockFallback =
    declaredTreatment === "optional"
      ? null
      : selectStockFallback(skin.photoFallback, design.key, format);
  const photoSrc = ownerPhoto ?? (useFallback ? stockFallback : null);
  const photo = photoSrc
    ? {
        src: photoSrc,
        ...(stockFallback && stockFallback !== photoSrc ? { fallback: stockFallback } : {}),
        ...(data.focal ? { focal: data.focal } : background?.kind === "photo" && background.focal ? { focal: background.focal } : {}),
      }
    : null;

  const scrim = photo ? (args.photoZone ? scrimOpacity(args.photoZone, text) : 0.45) : 0;

  // ── Layout (registro de famílias; fallback = Capa da Fase 1) ─────────────
  const layoutData: LayoutData = {
    ...texts,
    logoShape: overrides.logo?.shape ?? "round",
    services: ownerServices,
    promo: ownerPromo,
    validUntil: ownerValidUntil,
    // QR é dado opaco, não texto de display: não pode passar pelo sanitizer
    // de glifos (ele removeria ":"/"=" e corromperia a URL). O destino exato
    // do dono é codificado na matriz; o limite continua sendo 300 caracteres.
    qr:
      overrides.qr && overrides.qr.enabled !== false
        ? overrides.qr.data.trim().slice(0, 300)
        : "",
  };

  const built = layout.build({
    ctx,
    data: layoutData,
    photo,
    treatment,
    scrim,
    motif: design.variant.motif,
  });

  const layers = [...(gradientLayer ? [gradientLayer] : []), ...built.layers];

  // ── QR: desenhado só nas famílias com slot (as demais avisam) ────────────
  if (layoutData.qr && !layout.qr) {
    warn(
      "qr-unsupported",
      `O layout "${layout.id}" não tem slot de QR — o destino foi salvo, mas não é desenhado nesta família.`,
      "qr"
    );
  }

  return {
    layers,
    warnings,
    meta: {
      format,
      segment: skin.segment,
      bg: background?.kind === "color" ? background.color : bg,
      colors: { bg, panel, accent, accentInk, text, muted: safeMuted },
      hasPhoto: Boolean(photo) && treatment !== "none",
      fontFamilies: [...usedFonts],
      suggestions,
      ...(photo && treatment !== "none"
        ? {
            photo: {
              src: photo.src,
              rect: built.photoRect ?? photoRectFor(format, w, h, treatment),
              ...(photo.focal ? { focal: photo.focal } : {}),
              textZone: built.textZone,
            },
          }
        : {}),
      textZone: built.textZone,
    },
  };
}

