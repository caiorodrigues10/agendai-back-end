/**
 * Família Fase 2 — "Foto cheia com cartão".
 *
 * A fotografia cobre o canvas e recebe um scrim; um cartão opaco é sobreposto
 * na parte inferior para garantir leitura do conteúdo do dono. O cartão é
 * dimensionado a partir dos blocos presentes: não há uma faixa vazia
 * reservada para CTA, serviços ou tagline ausentes.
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
import {
  motifNodes,
  photoLayers,
  photoRectFor,
  vectorLayer,
} from "../kit";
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

const CARD = "rgba(255, 253, 248, 0.97)";
const CARD_INK = "#202A35";
const CARD_MUTED = "#5C6875";
const CARD_ACCENT = "#B54732";
const CARD_ACCENT_INK = "#FFFFFF";
const CARD_SHADOW = "rgba(8, 18, 28, 0.34)";

export function buildFotoCheiaCartao(args: LayoutArgs): LayoutResult {
  const { ctx, data, photo, treatment, scrim, motif } = args;
  const { w, h } = ctx.canvas;
  const has = phase2Presence(args);
  const services = phase2Services(data);

  const margin = Math.round(w * (ctx.format === "story" ? 0.07 : 0.06));
  const cardX = margin;
  const cardW = w - margin * 2;
  const pad = Math.round(w * 0.055);
  const contentX = cardX + pad;
  const contentW = cardW - pad * 2;
  const contentRight = contentX + contentW;
  const footerBottom = h - margin;
  const minCardTop = Math.round(h * (ctx.format === "story" ? 0.15 : 0.10));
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

  // Blocos da base da pilha, na ordem de baixo para cima.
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

  // Se muitos serviços ocuparem espaço, a chamada encolhe; o texto continua
  // dentro da caixa e é fittingizado pela primitiva.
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
  const hasPhoto = Boolean(photo) && treatment !== "none";
  const photoRect = photoRectFor(ctx.format, w, h, treatment);
  const layers: Layer[] = [];
  const nodes: unknown[] = [];

  // ── Foto de fundo + scrim ─────────────────────────────────────────────────
  if (hasPhoto && photo) {
    layers.push(...photoLayers(ctx, photo, treatment, scrim, photoRect, { direction: "down" }));
  } else {
    nodes.push(
      shape(ctx, {
        id: "foto-fallback-bg",
        x: 0,
        y: 0,
        w,
        h,
        background: `linear-gradient(145deg, ${ctx.colors.bg} 0%, ${ctx.colors.panel} 100%)`,
      })
    );
  }

  nodes.push(...motifNodes(ctx, motif, w, h));

  // ── Cartão sobreposto ─────────────────────────────────────────────────────
  if (hasContent) {
    nodes.push(
      shape(ctx, {
        id: "foto-card-shadow",
        x: cardX + 8,
        y: cardTop + 12,
        w: cardW,
        h: cardH,
        background: CARD_SHADOW,
        radius: 24,
      }),
      shape(ctx, {
        id: "foto-card",
        x: cardX,
        y: cardTop,
        w: cardW,
        h: cardH,
        background: CARD,
        radius: 24,
        border: "2px solid rgba(32, 42, 53, 0.16)",
      }),
      shape(ctx, {
        id: "foto-card-accent",
        x: cardX,
        y: cardTop,
        w: cardW,
        h: 10,
        background: CARD_ACCENT,
        radius: 24,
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
        plateColor: "rgba(255, 253, 248, 0.97)",
        monogramBg: CARD_ACCENT,
        monogramColor: CARD_ACCENT_INK,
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
        color: CARD_INK,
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
        background: CARD_ACCENT,
        color: CARD_ACCENT_INK,
        shape: "pill",
        rotate: 2,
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
        color: CARD_INK,
        highlightColor: CARD_ACCENT,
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
        color: CARD_INK,
        priceColor: CARD_ACCENT,
        accentColor: CARD_ACCENT,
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
        color: CARD_INK,
        background: "rgba(32, 42, 53, 0.08)",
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
        background: CARD_ACCENT,
        color: CARD_ACCENT_INK,
        fontSize: 30,
        radius: 14,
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
        color: CARD_MUTED,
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
        color: CARD_MUTED,
        align: ctx.align,
      })!
    );
  }

  if (has.qr) {
    nodes.push(
      shape(ctx, {
        id: "qr-card-frame",
        x: contentRight - qrSize - 8,
        y: innerBottom - qrSize - 8,
        w: qrSize + 16,
        h: qrSize + 16,
        background: "rgba(32, 42, 53, 0.08)",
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

  layers.push(vectorLayer(w, h, nodes));

  // ── Zona de texto sobre a arte ────────────────────────────────────────────
  const textZone: Rect = hasContent
    ? {
        x: contentX,
        y: Math.max(innerTop, has.headline ? headlineTop : innerTop),
        w: contentW,
        h: Math.max(80, innerBottom - Math.max(innerTop, has.headline ? headlineTop : innerTop)),
      }
    : { x: margin, y: Math.round(h * 0.4), w: contentW, h: Math.round(h * 0.2) };

  return {
    layers,
    textZone,
    ...(hasPhoto ? { photoRect } : {}),
  };
}
