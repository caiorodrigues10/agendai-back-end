/**
 * Layout #1 — "Capa: foto cheia + título grande" (família base da Fase 1).
 *
 * Posições em **frações do canvas** por formato (square/portrait/story), com
 * blocos ancorados de baixo para cima: cada bloco só ocupa espaço quando o
 * dono preencheu o dado E o elemento está visível (regra de ouro §1.3).
 * `text()` aplica fit e reduz a fonte até a caixa — nada estoura (teste de
 * overflow).
 *
 * Devolve as camadas (foto → vetorial) e a `textZone` — zona do texto sobre
 * a foto, para o resolve medir a luminância e calibrar o scrim.
 */
import type { Layer, Rect } from "../../_engine/types";
import type { DesignFormat } from "../spec";
import type { DesignCtx } from "../primitives/shared";
import { badge, contact, cta, line, logo, shape, text } from "../primitives";

export type CoverData = {
  /** Textos já sanitizados ("" = ausente → bloco não renderiza). */
  businessName: string;
  headline: string;
  highlight: string;
  tagline: string;
  cta: string;
  whatsapp: string;
  instagram: string;
  address: string;
  logoUrl: string | null;
};

export type CoverPhoto = {
  src: string;
  fallback?: string;
  focal?: { x: number; y: number };
};

export type CoverArgs = {
  ctx: DesignCtx;
  data: CoverData;
  /** Foto de fundo (upload/fallback) quando o tratamento usa imagem. */
  photo: CoverPhoto | null;
  treatment: "full" | "cutout" | "circle" | "duotone" | "none";
  /** Opacidade do scrim calibrada pela luminância da zona do texto. */
  scrim: number;
  motif: "none" | "lines" | "dots" | "diagonal" | "frame" | "texture" | "grid";
  /** Selo de promoção (só renderiza se o dono preencheu; label pronto). */
  promo?: { label: string } | null;
};

type Geo = { margin: number; gap: number; logoSize: number };

function geoFor(format: DesignFormat, w: number, h: number, density: "airy" | "full"): Geo {
  const margin = Math.round(w * (format === "story" ? 0.07 : 0.06));
  const base = format === "story" ? 0.022 : 0.028;
  return {
    margin,
    gap: Math.round(h * (density === "airy" ? base * 1.25 : base)),
    logoSize: Math.round(w * 0.14),
  };
}

/** Retângulo da foto por tratamento (frações do canvas). Exportado p/ resolve. */
export function photoRect(format: DesignFormat, w: number, h: number, treatment: CoverArgs["treatment"]): Rect {
  if (treatment === "circle") {
    const d = Math.round(w * 0.56);
    return { x: Math.round((w - d) / 2), y: Math.round(h * 0.10), w: d, h: d };
  }
  if (treatment === "cutout") return { x: 0, y: 0, w, h: Math.round(h * 0.56) };
  return { x: 0, y: 0, w, h };
}

/** Bloco decorativo do motivo (atrás do conteúdo, baixa opacidade). */
function motifNodes(ctx: DesignCtx, motif: CoverArgs["motif"], w: number, h: number): unknown[] {
  const accent = ctx.colors.accent;
  const m = Math.round(w * 0.05);
  switch (motif) {
    case "lines":
      return [
        line(ctx, { id: "motif-line-1", x: w - m - 220, y: m, w: 220, thickness: 6, color: accent }),
        line(ctx, { id: "motif-line-2", x: w - m - 140, y: m + 20, w: 140, thickness: 6, color: accent }),
      ];
    case "dots": {
      const dots: unknown[] = [];
      for (let i = 0; i < 5; i++) {
        dots.push(
          shape(ctx, {
            id: `motif-dot-${i}`,
            x: w - m - 24 - i * 34,
            y: m + 6,
            w: 16,
            h: 16,
            background: accent,
            radius: 999,
            opacity: 0.75,
          })
        );
      }
      return dots;
    }
    case "diagonal":
      return [
        shape(ctx, {
          id: "motif-diagonal",
          x: -Math.round(w * 0.2),
          y: Math.round(h * 0.08),
          w: Math.round(w * 0.7),
          h: 26,
          background: accent,
          opacity: 0.55,
          rotate: -32,
        }),
      ];
    case "frame":
      return [
        shape(ctx, {
          id: "motif-frame",
          x: m,
          y: m,
          w: w - m * 2,
          h: h - m * 2,
          background: "transparent",
          radius: 28,
          border: `4px solid ${accent}`,
          opacity: 0.55,
        }),
      ];
    case "texture": {
      const specks: unknown[] = [];
      for (let i = 0; i < 9; i++) {
        specks.push(
          shape(ctx, {
            id: `motif-speck-${i}`,
            x: m + ((i * 97) % (w - m * 2)),
            y: m + ((i * 211) % (h - m * 2)),
            w: 10,
            h: 10,
            background: accent,
            radius: 999,
            opacity: 0.35,
          })
        );
      }
      return specks;
    }
    default:
      return [];
  }
}

/** O dono preencheu E o elemento não foi ocultado? (regra de ouro) */
function present(ctx: DesignCtx, id: string, value: string): boolean {
  return Boolean(value?.trim()) && ctx.visible(id) !== false;
}

export function buildCover(args: CoverArgs): { layers: Layer[]; textZone: Rect } {
  const { ctx, data, photo, treatment, scrim, motif } = args;
  const { w, h } = ctx.canvas;
  const g = geoFor(ctx.format, w, h, ctx.density);
  const hasPhoto = Boolean(photo) && treatment !== "none";
  const vector: unknown[] = [];

  // ── Foto de fundo + scrim de proteção ────────────────────────────────────
  const layers: Layer[] = [];
  if (hasPhoto && photo) {
    const rect = photoRect(ctx.format, w, h, treatment);
    layers.push({
      kind: "photo",
      src: photo.src,
      ...(photo.fallback ? { fallbackSrc: photo.fallback } : {}),
      rect,
      fit: "cover",
      ...(photo.focal ? { focal: photo.focal } : {}),
      ...(treatment === "circle" ? { mask: "circle" as const } : {}),
      ...(treatment === "duotone" ? { tint: { color: ctx.colors.accent, opacity: 0.4, angle: 135 } } : {}),
    });
    const edgeFade = treatment === "circle" || treatment === "cutout";
    vector.push(
      shape(ctx, {
        id: "scrim",
        x: 0,
        y: 0,
        w,
        h,
        background: edgeFade
          ? `linear-gradient(180deg, rgba(0,0,0,0) 55%, rgba(0,0,0,${scrim}) 100%)`
          : `linear-gradient(180deg, rgba(0,0,0,0) 28%, rgba(0,0,0,${Math.max(scrim, 0.35)}) 72%)`,
      })
    );
  }

  vector.push(...motifNodes(ctx, motif, w, h));

  // ── Presença dos blocos (só o que o dono preencheu) ──────────────────────
  const has = {
    contacts:
      present(ctx, "contacts", data.whatsapp) ||
      present(ctx, "contacts", data.instagram) ||
      present(ctx, "contacts", data.address),
    cta: present(ctx, "cta", data.cta),
    tagline: present(ctx, "tagline", data.tagline),
    highlight: present(ctx, "highlight", data.highlight),
    headline: present(ctx, "headline", data.headline),
    logo: present(ctx, "logo", data.businessName) && ctx.visible("logo") !== false,
    promo: Boolean(args.promo?.label?.trim()) && ctx.visible("promo") !== false,
  };

  // ── Âncoras de baixo para cima (cada bloco só reserva espaço se existe) ──
  const ctaW = Math.min(w - g.margin * 2, 640);
  const ctaH = 96;
  const taglineH = 78;
  const highlightH = Math.round(h * 0.12);
  const headlineTop = Math.round(h * (ctx.density === "airy" ? 0.44 : 0.40));

  let cursor = h - g.margin;
  const anchors: { contacts?: number; cta?: number; tagline?: number; highlight?: number; headline?: number } = {};

  if (has.contacts) {
    cursor -= 36;
    anchors.contacts = cursor;
    cursor -= g.gap;
  }
  if (has.cta) {
    cursor -= ctaH;
    anchors.cta = cursor;
    cursor -= g.gap;
  }
  if (has.tagline) {
    cursor -= taglineH;
    anchors.tagline = cursor;
    cursor -= Math.round(g.gap * 0.7);
  }
  if (has.highlight) {
    cursor -= highlightH;
    anchors.highlight = cursor;
    cursor -= Math.round(g.gap * 0.5);
  }
  if (has.headline) {
    anchors.headline = headlineTop;
    // A chamada usa o espaço restante entre o topo e o último bloco.
    cursor = Math.max(headlineTop + Math.round(h * 0.14), cursor);
  }

  // ── Nós (posições finais já conhecidas) ─────────────────────────────────
  if (has.contacts) {
    vector.push(
      contact(ctx, {
        id: "contacts",
        parts: [data.whatsapp, data.instagram, data.address],
        x: g.margin,
        y: anchors.contacts!,
        w: w - g.margin * 2,
        fontSize: 26,
        color: ctx.colors.text,
        align: ctx.align,
      })!
    );
  }
  if (has.cta) {
    vector.push(
      cta(ctx, {
        id: "cta",
        label: data.cta,
        x: ctx.align === "center" ? Math.round((w - ctaW) / 2) : g.margin,
        y: anchors.cta!,
        w: ctaW,
        h: ctaH,
        background: ctx.colors.accent,
        color: ctx.colors.accentInk,
        fontSize: 34,
      })!
    );
  }
  if (has.tagline) {
    vector.push(
      text(ctx, {
        id: "tagline",
        value: data.tagline,
        x: g.margin,
        y: anchors.tagline!,
        w: w - g.margin * 2,
        h: taglineH,
        fontSize: 30,
        role: "body",
        color: ctx.colors.muted,
        align: ctx.align,
        fit: true,
        minFontSize: 20,
        lineHeight: 1.35,
      })!
    );
  }
  if (has.highlight) {
    vector.push(
      text(ctx, {
        id: "highlight",
        value: data.highlight,
        x: g.margin,
        y: anchors.highlight!,
        w: w - g.margin * 2,
        h: highlightH,
        fontSize: Math.round(w * 0.105),
        role: "heading",
        fontWeight: 900,
        color: ctx.colors.accent,
        align: ctx.align,
        fit: true,
        minFontSize: 40,
        lineHeight: 1,
      })!
    );
  }
  if (has.headline) {
    // Altura disponível = do topo da chamada até o próximo bloco presente.
    const nextTop = anchors.highlight ?? anchors.tagline ?? anchors.cta ?? anchors.contacts;
    const availH = Math.max(Math.round(h * 0.14), (nextTop ?? cursor) - anchors.headline!);
    vector.push(
      text(ctx, {
        id: "headline",
        value: data.headline,
        x: g.margin,
        y: anchors.headline!,
        w: w - g.margin * 2,
        h: availH,
        fontSize: Math.round(w * 0.115),
        role: "heading",
        fontWeight: 800,
        color: ctx.colors.text,
        align: ctx.align,
        fit: true,
        minFontSize: 44,
        lineHeight: 1.04,
      })!
    );
  }

  if (has.logo) {
    vector.push(
      logo(ctx, {
        id: "logo",
        src: data.logoUrl,
        name: data.businessName,
        x: g.margin,
        y: g.margin,
        size: g.logoSize,
        plateColor: "rgba(255,255,255,0.92)",
        monogramBg: ctx.colors.accent,
        monogramColor: ctx.colors.accentInk,
      })!
    );
  }

  if (has.promo && args.promo) {
    vector.push(
      badge(ctx, {
        id: "promo",
        label: args.promo.label,
        x: w - g.margin - 280,
        y: g.margin,
        w: 280,
        h: 72,
        fontSize: 30,
        background: ctx.colors.accent,
        color: ctx.colors.accentInk,
        shape: "pill",
        rotate: 3,
      })!
    );
  }

  // ── Zona de texto sobre a foto (medição de luminância → scrim) ───────────
  const zoneTops = [anchors.headline, anchors.highlight, anchors.tagline, anchors.cta, anchors.contacts].filter(
    (v): v is number => v !== undefined
  );
  const zoneTop = zoneTops.length ? Math.min(...zoneTops) : headlineTop;
  const zoneBottom = has.contacts ? anchors.contacts! + 36 : has.cta ? anchors.cta! + ctaH : h - g.margin;
  const textZone: Rect = { x: g.margin, y: zoneTop, w: w - g.margin * 2, h: Math.max(80, zoneBottom - zoneTop) };

  return {
    layers: [
      ...layers,
      { kind: "vector", node: { type: "div", props: { style: { width: w, height: h, position: "relative" as const }, children: vector } } },
    ],
    textZone,
  };
}

/** Linha de acento sob a chamada (usada pelos designs com motivo "lines"). */
export function accentRule(ctx: DesignCtx, x: number, y: number, w: number): unknown {
  return line(ctx, { id: "accent-rule", x, y, w, thickness: 8, color: ctx.colors.accent, radius: 999 });
}
