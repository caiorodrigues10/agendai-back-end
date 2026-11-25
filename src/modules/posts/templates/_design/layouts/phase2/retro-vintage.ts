/**
 * Família Fase 2 — "Retrô vintage".
 *
 * Composição de papel antigo: fundo sépia, moldura dupla, um cartão creme
 * deslocado como sombra e pequenos tapedes. Quando há foto, ela recebe um
 * banho sépia e fica atrás do cartão; o texto vive sobre o papel opaco.
 *
 * Todas as pilhas são montadas apenas com blocos presentes. A lista de
 * serviços, a validade, o CTA, os contatos e o QR não reservam espaço quando
 * o dono não os preencheu.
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

const SHADOW = "rgba(78, 47, 25, 0.28)";

export function buildRetroVintage(args: LayoutArgs): LayoutResult {
  const { ctx, data, photo, treatment, scrim, motif } = args;
  const { w, h } = ctx.canvas;
  // A textura vintage vem da composição; tinta, painel e destaque pertencem
  // à pele do segmento e passam pelas guardas de contraste do resolve.
  const PAPER = ctx.colors.bg;
  const PAPER_LIGHT = ctx.colors.panel;
  const INK = ctx.colors.text;
  const MUTED = ctx.colors.muted;
  const RED = ctx.colors.accent;
  const RED_INK = ctx.colors.accentInk;
  const WASH = "rgba(111, 70, 35, 0.20)";
  const has = phase2Presence(args);
  const services = phase2Services(data);

  // ── Geometria do papel e do cartão (proporções por formato) ───────────────
  const cardX = Math.round(w * 0.065);
  const cardY = Math.round(h * (ctx.format === "story" ? 0.055 : 0.08));
  const cardW = Math.round(w * 0.87);
  const cardH = Math.round(
    h * (ctx.format === "square" ? 0.84 : ctx.format === "portrait" ? 0.86 : 0.89)
  );
  const cardRight = cardX + cardW;
  const cardBottom = cardY + cardH;
  const pad = Math.round(w * 0.07);
  const innerX = cardX + pad;
  const innerW = cardW - pad * 2;
  const innerRight = innerX + innerW;
  const innerTop = cardY + pad;
  const innerBottom = cardBottom - pad;

  const gap = Math.round(h * (ctx.format === "story" ? 0.012 : 0.015));
  const smallGap = Math.max(8, Math.round(gap * 0.62));
  const logoSize = Math.round(Math.min(w * 0.105, h * 0.105));
  const promoW = has.promo ? Math.min(260, Math.round(innerW * 0.34)) : 0;
  const promoH = 60;
  const nameX = innerX + (has.logo ? logoSize + 14 : 0);
  const promoX = innerRight - promoW;
  const nameW = Math.max(
    0,
    innerRight - nameX - (has.promo ? promoW + 18 : 0)
  );
  const headerH = Math.max(has.logo ? logoSize : 0, has.promo ? promoH : 0, has.businessName ? 42 : 0);
  const headlineTop = innerTop + headerH + (headerH ? gap : 0);

  // ── Pilha inferior: só entram blocos realmente preenchidos ───────────────
  const qrSize = has.qr ? Math.round(Math.min(w * 0.13, h * 0.09)) : 0;
  const stackBottom = innerBottom - (has.qr ? qrSize + smallGap : 0);
  const contactsH = 34;
  const ctaH = ctx.format === "story" ? 86 : 78;
  const validFont = 24;
  const validH = phase2ValidityHeight(validFont, ctx.textScale, "pill");
  const taglineH = ctx.format === "story" ? 66 : 58;
  // No quadrado, uma escala extrema precisa ceder parte da faixa da headline
  // para a validade e para a lista de serviços; o texto ainda sofre fit.
  const minHeadlineH = ctx.textScale > 1.7 ? 56 : 72;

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

  const stackLimit = headlineTop + (has.headline ? minHeadlineH + gap : 0);
  const stack = phase2FitStack(stackBottom, Math.max(0, stackBottom - stackLimit), stackSpecs);
  const anchors = stack.anchors;
  const stackTop = stack.stackTop;
  const serviceMetrics = phase2ServiceMetrics(ctx, services.length, stack.serviceRow);
  const headlineH = has.headline
    ? Math.max(minHeadlineH, stackTop - gap - headlineTop)
    : 0;

  const layers: Layer[] = [];
  const nodes: unknown[] = [];
  const hasPhoto = Boolean(photo) && treatment !== "none";
  const photoRect = photoRectFor(ctx.format, w, h, treatment);

  // ── Papel/fundo + foto sépia ──────────────────────────────────────────────
  if (hasPhoto && photo) {
    layers.push(...photoLayers(ctx, photo, treatment, scrim, photoRect, { direction: "none" }));
    nodes.push(
      shape(ctx, {
        id: "retro-photo-wash",
        x: 0,
        y: 0,
        w,
        h,
        background: WASH,
      })
    );
  } else {
    nodes.push(
      shape(ctx, {
        id: "retro-paper",
        x: 0,
        y: 0,
        w,
        h,
        background: `linear-gradient(145deg, ${PAPER} 0%, #F3E2C0 52%, ${PAPER} 100%)`,
      })
    );
  }

  nodes.push(...motifNodes(ctx, motif, w, h));

  // Moldura externa, tapedes e sombra do cartão.
  nodes.push(
    shape(ctx, {
      id: "retro-outer-frame",
      x: Math.round(w * 0.035),
      y: Math.round(h * 0.03),
      w: Math.round(w * 0.93),
      h: Math.round(h * 0.94),
      background: "transparent",
      radius: 26,
      border: `5px solid ${INK}`,
      opacity: 0.72,
    }),
    shape(ctx, {
      id: "retro-tape-top",
      x: Math.round(w * 0.38),
      y: cardY - Math.round(h * 0.012),
      w: Math.round(w * 0.24),
      h: Math.round(h * 0.022),
      background: "#D8A34B",
      radius: 5,
      opacity: 0.82,
      rotate: -2,
    }),
    shape(ctx, {
      id: "retro-tape-side",
      x: cardRight - Math.round(w * 0.055),
      y: cardY + Math.round(h * 0.18),
      w: Math.round(w * 0.07),
      h: Math.round(h * 0.018),
      background: "#D8A34B",
      radius: 5,
      opacity: 0.72,
      rotate: 4,
    }),
    shape(ctx, {
      id: "retro-card-shadow",
      x: cardX + 11,
      y: cardY + 13,
      w: cardW,
      h: cardH,
      background: SHADOW,
      radius: 22,
    }),
    shape(ctx, {
      id: "retro-card",
      x: cardX,
      y: cardY,
      w: cardW,
      h: cardH,
      background: PAPER_LIGHT,
      radius: 22,
      border: `3px solid rgba(59, 40, 27, 0.78)`,
    }),
    shape(ctx, {
      id: "retro-card-inner-frame",
      x: cardX + 13,
      y: cardY + 13,
      w: cardW - 26,
      h: cardH - 26,
      background: "transparent",
      radius: 14,
      border: `2px solid rgba(163, 72, 50, 0.35)`,
    })
  );

  // ── Cabeçalho do cartão ───────────────────────────────────────────────────
  if (has.logo) {
    nodes.push(
      logo(ctx, {
        id: "logo",
        src: data.logoUrl,
        name: data.businessName,
        x: innerX,
        y: innerTop,
        size: logoSize,
        shape: data.logoShape,
        plate: true,
        plateColor: "rgba(255, 248, 232, 0.96)",
        monogramBg: RED,
        monogramColor: RED_INK,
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
        color: INK,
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
        background: RED,
        color: RED_INK,
        shape: "pill",
        rotate: -2,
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
        x: innerX,
        y: headlineTop,
        w: innerW,
        h: headlineH,
        fontSize: Math.round(w * (stack.blocks.length <= 1 ? 0.118 : 0.106)),
        color: INK,
        highlightColor: RED,
        align: ctx.align,
        minFontSize: 34,
        lineHeight: 1.03,
      })
    );
  }

  // ── Serviços, validade, CTA, legenda e contatos ─────────────────────────
  if (has.services) {
    nodes.push(
      servicesList(ctx, {
        id: "services",
        items: services,
        x: innerX,
        y: anchors.services ?? stackBottom,
        w: innerW,
        rowHeight: serviceMetrics.rowHeight,
        fontSize: serviceMetrics.fontSize,
        panel: false,
        color: INK,
        priceColor: RED,
        accentColor: RED,
        divider: true,
        align: ctx.align,
      })!
    );
  }

  if (has.validUntil) {
    nodes.push(
      validUntil(ctx, {
        id: "validUntil",
        value: phase2Validity(data.validUntil, innerW, validFont, ctx.textScale),
        x: innerX,
        y: anchors.validUntil ?? stackBottom,
        fontSize: validFont,
        color: INK,
        background: "rgba(116, 90, 67, 0.12)",
        shape: "pill",
      })!
    );
  }

  if (has.cta) {
    const buttonW = Math.min(innerW, 560);
    const buttonX = ctx.align === "center" ? innerX + Math.round((innerW - buttonW) / 2) : innerX;
    const label = phase2OneLine(
      data.cta,
      phase2MaxChars(buttonW, 30, ctx.textScale, 0.62, 64)
    );
    nodes.push(
      cta(ctx, {
        id: "cta",
        label,
        x: buttonX,
        y: anchors.cta ?? stackBottom,
        w: buttonW,
        h: stack.heights.cta ?? ctaH,
        background: RED,
        color: RED_INK,
        fontSize: 30,
        radius: 10,
        role: "heading",
      })!
    );
  }

  if (has.tagline) {
    nodes.push(
      text(ctx, {
        id: "tagline",
        value: data.tagline,
        x: innerX,
        y: anchors.tagline ?? stackBottom,
        w: innerW,
        h: stack.heights.tagline ?? taglineH,
        fontSize: 28,
        color: MUTED,
        role: "script",
        align: ctx.align,
        fit: true,
        minFontSize: 20,
        lineHeight: 1.22,
      })!
    );
  }

  if (has.contacts) {
    const contactW = innerW - (has.qr ? qrSize + 16 : 0);
    const contactFont = 24;
    const parts = phase2ContactParts(
      [data.whatsapp, data.instagram, data.address],
      phase2MaxChars(contactW, contactFont, ctx.textScale, 0.55)
    );
    nodes.push(
      contact(ctx, {
        id: "contacts",
        parts,
        x: innerX,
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
        id: "qr-paper-frame",
        x: innerRight - qrSize - 8,
        y: innerBottom - qrSize - 8,
        w: qrSize + 16,
        h: qrSize + 16,
        background: "rgba(116, 90, 67, 0.16)",
        radius: 12,
      }),
      qr(ctx, {
        id: "qr",
        value: data.qr,
        x: innerRight - qrSize,
        y: innerBottom - qrSize,
        size: qrSize,
        radius: 8,
      })!
    );
  }

  layers.push(vectorLayer(w, h, nodes));

  // ── Zona principal de texto ───────────────────────────────────────────────
  const zoneTop = has.headline ? headlineTop : Math.min(stackTop, innerTop + headerH);
  const zoneBottom = has.qr ? innerBottom - qrSize - smallGap : innerBottom;
  const textZone: Rect = {
    x: innerX,
    y: Math.max(innerTop, zoneTop),
    w: innerW,
    h: Math.max(80, zoneBottom - Math.max(innerTop, zoneTop)),
  };

  return {
    layers,
    textZone,
    ...(hasPhoto ? { photoRect } : {}),
  };
}
