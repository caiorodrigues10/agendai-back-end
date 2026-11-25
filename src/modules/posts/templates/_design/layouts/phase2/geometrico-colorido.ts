/**
 * Família Fase 2 — "Geométrico colorido".
 *
 * A identidade vem de blocos, círculos e faixas em cores vivas. O conteúdo
 * do dono fica num painel claro com tinta escura, garantindo contraste
 * mesmo quando a paleta da segmentação muda. A foto não é usada nesta
 * família: a forma geométrica é a própria arte.
 */
import type { Layer, Rect } from "../../../_engine/types";
import {
  badge,
  contact,
  cta,
  logo,
  qr,
  servicesList,
  shape,
  text,
  validUntil,
} from "../../primitives";
import { vectorLayer } from "../kit";
import type { LayoutArgs, LayoutResult } from "../types";
import {
  phase2ContactParts,
  phase2FitStack,
  phase2Headline,
  phase2MaxChars,
  phase2OneLine,
  phase2Presence,
  phase2PromoText,
  phase2ServiceMetrics,
  phase2Services,
  phase2Validity,
  phase2ValidityHeight,
  type Phase2StackSpec,
} from "./_common";

/** Mistura dois hexadecimais para criar variações decorativas da pele. */
function mixHex(colorA: string, colorB: string, weightB: number): string {
  const parse = (value: string): [number, number, number] => {
    const match = /^#([0-9A-Fa-f]{6})$/.exec(value);
    if (!match) return [0, 0, 0];
    const number = Number.parseInt(match[1], 16);
    return [(number >> 16) & 255, (number >> 8) & 255, number & 255];
  };
  const a = parse(colorA);
  const b = parse(colorB);
  const weight = Math.max(0, Math.min(1, weightB));
  const channels = a.map((value, index) =>
    Math.round(value * (1 - weight) + b[index] * weight)
      .toString(16)
      .padStart(2, "0")
  );
  return `#${channels.join("")}`;
}

export function buildGeometricoColorido(args: LayoutArgs): LayoutResult {
  const { ctx, data } = args;
  const { w, h } = ctx.canvas;
  // A identidade vem da composição geométrica; as cores principals vêm da
  // pele do segmento. As formas secundárias são derivados do destaque, então
  // dois segmentos nunca produzem a mesma arte byte a byte.
  const CANVAS = ctx.colors.bg;
  const PANEL = ctx.colors.panel;
  const NAVY = ctx.colors.text;
  const MUTED = ctx.colors.muted;
  const ORANGE = ctx.colors.accent;
  const TEAL = ctx.colors.accent;
  const TEAL_DECOR = mixHex(ctx.colors.accent, ctx.colors.text, 0.45);
  const YELLOW = mixHex(ctx.colors.accent, "#FFF3B0", 0.55);
  const PURPLE = mixHex(ctx.colors.accent, "#6D4AFF", 0.4);
  const has = phase2Presence(args);
  const services = phase2Services(data);

  const margin = Math.round(w * (ctx.format === "story" ? 0.07 : 0.06));
  const cardX = margin;
  const cardW = w - margin * 2;
  const pad = Math.round(w * 0.06);
  const contentX = cardX + pad;
  const contentW = cardW - pad * 2;
  const contentRight = contentX + contentW;
  const footerBottom = h - margin;
  const minCardTop = Math.round(h * (ctx.format === "story" ? 0.14 : 0.11));
  const gap = Math.round(h * (ctx.format === "story" ? 0.012 : 0.015));
  const smallGap = Math.max(8, Math.round(gap * 0.62));

  const logoSize = Math.round(Math.min(w * 0.10, h * 0.10));
  const promoW = has.promo ? Math.min(260, Math.round(contentW * 0.34)) : 0;
  const promoH = 60;
  const nameX = contentX + (has.logo ? logoSize + 14 : 0);
  const promoX = contentRight - promoW;
  const nameW = Math.max(0, contentRight - nameX - (has.promo ? promoW + 18 : 0));
  const headerH = Math.max(has.logo ? logoSize : 0, has.promo ? promoH : 0, has.businessName ? 42 : 0);
  const headerPart = headerH + (headerH ? gap : 0);

  const contactsH = 34;
  const ctaH = ctx.format === "story" ? 86 : 78;
  const validFont = 24;
  const validH = phase2ValidityHeight(validFont, ctx.textScale, "pill");
  const taglineH = ctx.format === "story" ? 66 : 58;
  const qrSize = has.qr ? Math.round(Math.min(w * 0.14, h * 0.09)) : 0;
  const qrPart = has.qr ? qrSize + smallGap : 0;
  const desiredHeadlineH = Math.round(
    h * (ctx.format === "square" ? 0.18 : ctx.format === "portrait" ? 0.17 : 0.15)
  );

  const maxContentH = footerBottom - minCardTop - pad * 2;
  const minHeadlineH = 72;
  const defaultService = phase2ServiceMetrics(ctx, services.length);
  const stackSpecs: Phase2StackSpec[] = [];
  const serviceDividerH = services.length > 1 ? (services.length - 1) * 2 : 0;
  if (has.contacts) {
    stackSpecs.push({ key: "contacts", h: contactsH, minH: 20, gap: smallGap, minGap: 2 });
  }
  if (has.cta) {
    stackSpecs.push({ key: "cta", h: ctaH, minH: 60, gap: smallGap, minGap: 2 });
  }
  if (has.validUntil) {
    stackSpecs.push({ key: "validUntil", h: validH, minH: validH, gap: smallGap, minGap: 2 });
  }
  if (has.services) {
    stackSpecs.push({
      key: "services",
      h: defaultService.height + serviceDividerH,
      minH: services.length * 24 + serviceDividerH,
      gap: has.tagline ? gap : 0,
      minGap: has.tagline ? 8 : 0,
      service: {
        count: services.length,
        desiredRow: defaultService.rowHeight,
        minRow: 24,
        extraH: serviceDividerH,
      },
    });
  }
  if (has.tagline) {
    stackSpecs.push({ key: "tagline", h: taglineH, minH: 50, gap: 0, minGap: 0 });
  }

  const stackBottom = footerBottom - pad - qrPart;
  const stackAvailableH = Math.max(
    0,
    maxContentH -
      headerPart -
      qrPart -
      (has.headline ? minHeadlineH + gap : 0)
  );
  const stack = phase2FitStack(stackBottom, stackAvailableH, stackSpecs);
  const anchors = stack.anchors;
  const stackTop = stack.stackTop;
  const serviceMetrics = phase2ServiceMetrics(ctx, services.length, stack.serviceRow);

  const remainingForHeadline = maxContentH - headerPart - qrPart - stack.stackH;
  const headlineH = has.headline
    ? Math.max(minHeadlineH, Math.min(desiredHeadlineH, remainingForHeadline - gap))
    : 0;
  const requiredContentH =
    headerPart + (has.headline ? headlineH + gap : 0) + stack.stackH + qrPart;
  const cardTop = Math.max(minCardTop, footerBottom - (requiredContentH + pad * 2));
  const cardBottom = footerBottom;
  const cardH = cardBottom - cardTop;
  const innerTop = cardTop + pad;
  const innerBottom = cardBottom - pad;
  const headlineTop = innerTop + headerPart;
  const headlineBoxH = has.headline
    ? Math.max(minHeadlineH, Math.min(headlineH, stackTop - gap - headlineTop))
    : 0;

  const hasContent =
    has.logo ||
    has.businessName ||
    has.headline ||
    has.tagline ||
    has.cta ||
    has.contacts ||
    has.services ||
    has.validUntil ||
    has.promo ||
    has.qr;
  const nodes: unknown[] = [];

  // ── Geometria de fundo (atrás do painel, nunca sob o texto) ───────────────
  nodes.push(
    shape(ctx, {
      id: "geo-bg",
      x: 0,
      y: 0,
      w,
      h,
      background: CANVAS,
    }),
    shape(ctx, {
      id: "geo-circle-orange",
      x: 0,
      y: 0,
      w: Math.round(w * 0.34),
      h: Math.round(w * 0.34),
      background: ORANGE,
      radius: 999,
    }),
    shape(ctx, {
      id: "geo-square-teal",
      x: Math.round(w * 0.74),
      y: Math.round(h * 0.055),
      w: Math.round(w * 0.25),
      h: Math.round(w * 0.25),
      background: TEAL_DECOR,
      radius: 28,
    }),
    shape(ctx, {
      id: "geo-circle-yellow",
      x: Math.round(w * 0.70),
      y: Math.round(h - w * 0.30),
      w: Math.round(w * 0.30),
      h: Math.round(w * 0.30),
      background: YELLOW,
      radius: 999,
    }),
    shape(ctx, {
      id: "geo-block-purple",
      x: 0,
      y: Math.round(h - w * 0.21),
      w: Math.round(w * 0.30),
      h: Math.round(w * 0.20),
      background: PURPLE,
      radius: 24,
    }),
    shape(ctx, {
      id: "geo-dot-1",
      x: Math.round(w * 0.11),
      y: Math.round(h * 0.08),
      w: 22,
      h: 22,
      background: NAVY,
      radius: 999,
    }),
    shape(ctx, {
      id: "geo-dot-2",
      x: Math.round(w * 0.145),
      y: Math.round(h * 0.08),
      w: 22,
      h: 22,
      background: NAVY,
      radius: 999,
    }),
    shape(ctx, {
      id: "geo-dot-3",
      x: Math.round(w * 0.18),
      y: Math.round(h * 0.08),
      w: 22,
      h: 22,
      background: NAVY,
      radius: 999,
    })
  );

  // ── Painel de conteúdo ────────────────────────────────────────────────────
  if (hasContent) {
    nodes.push(
      shape(ctx, {
        id: "geo-panel-shadow",
        x: cardX + 8,
        y: cardTop + 10,
        w: cardW,
        h: cardH,
        background: "rgba(23, 50, 77, 0.20)",
        radius: 28,
      }),
      shape(ctx, {
        id: "geo-panel",
        x: cardX,
        y: cardTop,
        w: cardW,
        h: cardH,
        background: PANEL,
        radius: 28,
        border: "3px solid rgba(23, 50, 77, 0.14)",
      }),
      shape(ctx, {
        id: "geo-panel-stripe",
        x: cardX,
        y: cardTop,
        w: Math.round(w * 0.18),
        h: 12,
        background: ORANGE,
        radius: 28,
      })
    );
  }

  // ── Cabeçalho ─────────────────────────────────────────────────────────────
  if (has.logo) {
    nodes.push(
      logo(ctx, {
        id: "logo",
        src: data.logoUrl,
        name: data.businessName,
        x: contentX,
        y: innerTop,
        size: logoSize,
        shape: data.logoShape,
        plate: true,
        plateColor: "rgba(255, 253, 247, 0.97)",
        monogramBg: ORANGE,
        monogramColor: ctx.colors.accentInk,
      })!
    );
  }

  if (has.businessName && nameW > 80) {
    nodes.push(
      text(ctx, {
        id: "businessName",
        value: data.businessName,
        x: nameX,
        y: innerTop + Math.max(0, Math.round((logoSize - 34) / 2)),
        w: nameW,
        h: 42,
        fontSize: 27,
        role: "heading",
        fontWeight: 700,
        color: NAVY,
        align: ctx.align,
        fit: true,
        minFontSize: 18,
        lineHeight: 1.1,
      })!
    );
  }

  if (has.promo && data.promo) {
    nodes.push(
      badge(ctx, {
        id: "promo",
        label: phase2PromoText(data.promo, promoW, 23, ctx.textScale),
        x: promoX,
        y: innerTop,
        w: promoW,
        h: promoH,
        fontSize: 23,
        background: ORANGE,
        color: ctx.colors.accentInk,
        shape: "pill",
        rotate: -3,
      })!
    );
  }

  // ── Chamada ───────────────────────────────────────────────────────────────
  if (has.headline) {
    nodes.push(
      phase2Headline(ctx, {
        id: "headline",
        value: data.headline,
        highlight: has.highlight ? data.highlight : undefined,
        x: contentX,
        y: headlineTop,
        w: contentW,
        h: headlineBoxH,
        fontSize: Math.round(w * (stack.blocks.length <= 1 ? 0.118 : 0.106)),
        color: NAVY,
        highlightColor: TEAL,
        align: ctx.align,
        minFontSize: 34,
        lineHeight: 1.03,
      })
    );
  }

  // ── Serviços ──────────────────────────────────────────────────────────────
  if (has.services) {
    nodes.push(
      servicesList(ctx, {
        id: "services",
        items: services,
        x: contentX,
        y: anchors.services ?? stackBottom,
        w: contentW,
        rowHeight: serviceMetrics.rowHeight,
        fontSize: serviceMetrics.fontSize,
        panel: false,
        color: NAVY,
        priceColor: TEAL,
        accentColor: ORANGE,
        divider: true,
        align: ctx.align,
      })!
    );
  }

  if (has.validUntil) {
    nodes.push(
      validUntil(ctx, {
        id: "validUntil",
        value: phase2Validity(data.validUntil, contentW, validFont, ctx.textScale),
        x: contentX,
        y: anchors.validUntil ?? stackBottom,
        fontSize: validFont,
        color: NAVY,
        background: "rgba(0, 122, 120, 0.10)",
        shape: "pill",
      })!
    );
  }

  if (has.cta) {
    const buttonW = Math.min(contentW, 570);
    const buttonX = ctx.align === "center" ? contentX + Math.round((contentW - buttonW) / 2) : contentX;
    nodes.push(
      cta(ctx, {
        id: "cta",
        label: phase2OneLine(
          data.cta,
          phase2MaxChars(buttonW, 30, ctx.textScale, 0.62, 64)
        ),
        x: buttonX,
        y: anchors.cta ?? stackBottom,
        w: buttonW,
        h: stack.heights.cta ?? ctaH,
        background: NAVY,
        color: CANVAS,
        fontSize: 30,
        radius: 16,
        role: "heading",
      })!
    );
  }

  if (has.tagline) {
    nodes.push(
      text(ctx, {
        id: "tagline",
        value: data.tagline,
        x: contentX,
        y: anchors.tagline ?? stackBottom,
        w: contentW,
        h: stack.heights.tagline ?? taglineH,
        fontSize: 28,
        color: MUTED,
        role: "body",
        align: ctx.align,
        fit: true,
        minFontSize: 20,
        lineHeight: 1.22,
      })!
    );
  }

  if (has.contacts) {
    const contactW = contentW - (has.qr ? qrSize + 16 : 0);
    const contactFont = 24;
    nodes.push(
      contact(ctx, {
        id: "contacts",
        parts: phase2ContactParts(
          [data.whatsapp, data.instagram, data.address],
          phase2MaxChars(contactW, contactFont, ctx.textScale, 0.55)
        ),
        x: contentX,
        y: anchors.contacts ?? stackBottom,
        w: contactW,
        fontSize: contactFont,
        color: MUTED,
        align: ctx.align,
      })!
    );
  }

  if (has.qr) {
    nodes.push(
      shape(ctx, {
        id: "qr-geo-frame",
        x: contentRight - qrSize - 8,
        y: innerBottom - qrSize - 8,
        w: qrSize + 16,
        h: qrSize + 16,
        background: "rgba(0, 122, 120, 0.12)",
        radius: 12,
      }),
      qr(ctx, {
        id: "qr",
        value: data.qr,
        x: contentRight - qrSize,
        y: innerBottom - qrSize,
        size: qrSize,
        radius: 8,
      })!
    );
  }

  const layers: Layer[] = [vectorLayer(w, h, nodes)];

  const textZone: Rect = hasContent
    ? {
        x: contentX,
        y: Math.max(innerTop, has.headline ? headlineTop : innerTop),
        w: contentW,
        h: Math.max(80, innerBottom - Math.max(innerTop, has.headline ? headlineTop : innerTop)),
      }
    : { x: margin, y: Math.round(h * 0.4), w: contentW, h: Math.round(h * 0.2) };

  return { layers, textZone };
}
