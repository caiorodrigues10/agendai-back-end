import type { Layer, Rect } from "../../../_engine/types";
import {
  contact,
  cta,
  headline,
  logo,
  promoLabel,
  qr,
  servicesList,
  shape,
  text,
  validUntil,
} from "../../primitives";
import { anchorUp, geoFor, motifNodes, photoLayers, present, vectorLayer, type AnchorBlock } from "../kit";
import {
  phase2NamedOnlyServiceMetrics,
  phase2SparseServiceMetrics,
  phase2SparseStoryServiceMetrics,
} from "./_common";
import type { LayoutArgs, LayoutResult } from "../types";

/**
 * Família "Vale-presente": composição de ticket, com canhoto, recorte lateral,
 * título centralizado e dados auxiliares abaixo do cartão. O título só é
 * centralizado verticalmente quando não há promoção no canhoto.
 */
export function buildValePresente(args: LayoutArgs): LayoutResult {
  const { ctx, data, photo, treatment, scrim, motif } = args;
  const { w, h } = ctx.canvas;
  const g = geoFor(ctx.format, w, h, ctx.density);
  const layers: Layer[] = [];
  const nodes: unknown[] = [];

  const services = Array.isArray(data.services)
    ? data.services.filter((item) => Boolean(item?.name?.trim())).slice(0, 8)
    : [];
  const sparseStory = ctx.format === "story" && services.length >= 1 && services.length <= 4;
  const has = {
    logo: ctx.visible("logo") !== false && Boolean(data.logoUrl?.trim() || data.businessName?.trim()),
    businessName: present(ctx, "businessName", data.businessName),
    headline: present(ctx, "headline", data.headline),
    tagline: present(ctx, "tagline", data.tagline),
    contacts:
      present(ctx, "contacts", data.whatsapp) ||
      present(ctx, "contacts", data.instagram) ||
      present(ctx, "contacts", data.address),
    cta: present(ctx, "cta", data.cta),
    validUntil: present(ctx, "validUntil", data.validUntil),
    qr: present(ctx, "qr", data.qr),
    services: services.length > 0 && ctx.visible("services") !== false,
  };
  const promoText = data.promo ? promoLabel(data.promo, false).trim() : "";
  const hasPromo = Boolean(promoText) && ctx.visible("promo") !== false;

  const photoRect: Rect = { x: 0, y: 0, w, h };
  if (photo && treatment !== "none") {
    layers.push(...photoLayers(ctx, photo, treatment, scrim, photoRect, { direction: "none" }));
  }
  nodes.push(...motifNodes(ctx, motif, w, h));

  // ── Cartão / ticket ──────────────────────────────────────────────────────
  const cardX = g.margin;
  const cardY = Math.round(h * (ctx.format === "story" ? 0.08 : ctx.format === "portrait" ? 0.1 : 0.12));
  const cardW = g.contentW;
  const cardH = Math.round(h * (sparseStory ? 0.52 : 0.46));
  const cardBottom = cardY + cardH;
  const radius = Math.round(w * 0.032);
  const padding = Math.round(w * 0.025);
  const stubW = Math.round(cardW * 0.28);
  const stubX = cardX;
  const mainX = cardX + stubW;
  const mainW = cardW - stubW;
  const perforationX = mainX;

  const card = shape(ctx, {
    id: "gift-card",
    x: cardX,
    y: cardY,
    w: cardW,
    h: cardH,
    background: ctx.colors.panel,
    radius,
    border: `2px solid ${ctx.colors.accent}`,
  });
  if (card) nodes.push(card);

  const stubTint = shape(ctx, {
    id: "gift-card-stub",
    x: stubX,
    y: cardY,
    w: stubW,
    h: cardH,
    background: withAlpha(ctx.colors.accent, 0.08),
    radius,
  });
  if (stubTint) nodes.push(stubTint);

  nodes.push(
    shape(ctx, {
      id: "gift-card-perforation",
      x: perforationX - 1,
      y: cardY + padding,
      w: 2,
      h: cardH - padding * 2,
      background: "transparent",
      border: `2px dashed ${withAlpha(ctx.colors.accent, 0.7)}`,
    })
  );

  const notch = Math.round(w * 0.024);
  const notchY = cardY + Math.round(cardH * 0.5) - Math.round(notch * 0.5);
  for (const [id, x] of [
    ["gift-card-notch-left", cardX - Math.round(notch * 0.5)],
    ["gift-card-notch-right", cardX + cardW - Math.round(notch * 0.5)],
  ] as const) {
    const node = shape(ctx, {
      id,
      x,
      y: notchY,
      w: notch,
      h: notch,
      background: ctx.colors.bg,
      radius: 999,
    });
    if (node) nodes.push(node);
  }

  // ── Canhoto: promoção e/ou QR ────────────────────────────────────────────
  const stubInnerX = stubX + padding;
  const stubInnerW = stubW - padding * 2;
  const qrSize = has.qr ? Math.round(w * 0.105) : 0;
  const promoMaxH = cardH - padding * 2 - (has.qr ? qrSize + Math.round(g.gap * 0.6) : 0);
  const promoSize = Math.min(stubInnerW * 0.76, cardH * 0.34, Math.max(80, promoMaxH * 0.72));

  if (hasPromo) {
    const promoY = cardY + padding;
    nodes.push(
      shape(ctx, {
        id: "promo-surface",
        x: stubX + Math.round((stubW - promoSize) / 2),
        y: promoY,
        w: promoSize,
        h: promoSize,
        background: ctx.colors.accent,
        radius: 999,
      })
    );
    const promoNode = text(ctx, {
      id: "promo",
      value: promoText,
      x: stubX + Math.round((stubW - promoSize) / 2) + Math.round(promoSize * 0.1),
      y: promoY + Math.round(promoSize * 0.1),
      w: Math.round(promoSize * 0.8),
      h: Math.round(promoSize * 0.8),
      fontSize: Math.round(promoSize * 0.25),
      role: "heading",
      fontWeight: 900,
      color: ctx.colors.accentInk,
      align: "center",
      fit: true,
      minFontSize: 12,
      lineHeight: 1.02,
    });
    if (promoNode) nodes.push(promoNode);
  }
  if (has.qr) {
    const qrNode = qr(ctx, {
      id: "qr",
      value: data.qr,
      x: stubX + Math.round((stubW - qrSize) / 2),
      y: cardBottom - padding - qrSize,
      size: qrSize,
      radius: Math.round(w * 0.01),
    });
    if (qrNode) nodes.push(qrNode);
  }

  // ── Área principal: marca, título e validade ─────────────────────────────
  const mainInnerX = mainX + padding;
  const mainInnerW = mainW - padding * 2;
  const logoSize = Math.round(w * 0.065);
  const nameH = Math.round(h * 0.032);
  const brandH = has.logo || has.businessName ? Math.max(has.logo ? logoSize : 0, has.businessName ? nameH : 0) : 0;
  const brandY = cardY + padding;

  if (has.logo) {
    const logoNode = logo(ctx, {
      id: "logo",
      src: data.logoUrl,
      name: data.businessName,
      x: mainInnerX,
      y: brandY,
      size: logoSize,
      shape: data.logoShape,
      plateColor: withAlpha(ctx.colors.bg, 0.92),
      monogramBg: ctx.colors.accent,
      monogramColor: ctx.colors.accentInk,
    });
    if (logoNode) nodes.push(logoNode);
  }
  if (has.businessName) {
    const nameX = has.logo ? mainInnerX + logoSize + Math.round(g.gap * 0.4) : mainInnerX;
    const nameW = Math.max(40, mainInnerW - (has.logo ? logoSize + Math.round(g.gap * 0.4) : 0));
    const nameNode = text(ctx, {
      id: "businessName",
      value: data.businessName,
      x: nameX,
      y: brandY + Math.round(Math.max(0, logoSize - nameH) / 2),
      w: nameW,
      h: nameH,
      fontSize: Math.round(w * 0.024),
      role: "heading",
      fontWeight: 700,
      color: ctx.colors.text,
      align: ctx.align,
      fit: true,
      minFontSize: 12,
      lineHeight: 1.1,
    });
    if (nameNode) nodes.push(nameNode);
  }

  const validH = has.validUntil ? Math.round(h * 0.035) : 0;
  const validY = has.validUntil ? cardBottom - padding - validH : undefined;
  const titleZoneTop = brandH > 0 ? brandY + brandH + Math.round(g.gap * 0.55) : cardY + padding;
  const titleZoneBottom = validY !== undefined ? validY - Math.round(g.gap * 0.55) : cardBottom - padding;
  const titleZoneH = Math.max(0, titleZoneBottom - titleZoneTop);
  const titleH = has.headline ? Math.min(Math.round(h * 0.115), titleZoneH) : 0;
  const titleY = hasPromo && !sparseStory
    ? titleZoneTop
    : titleZoneTop + Math.max(0, Math.round((titleZoneH - titleH) / 2));

  if (has.headline && titleH > 0) {
    const titleNode = headline(ctx, {
      id: "headline",
      value: data.headline,
      highlight: data.highlight,
      x: mainInnerX,
      y: titleY,
      w: mainInnerW,
      h: titleH,
      fontSize: Math.round(w * 0.075),
      color: ctx.colors.text,
      highlightColor: ctx.colors.accent,
      align: "center",
      fit: true,
      minFontSize: 16,
      lineHeight: 1.04,
    });
    if (titleNode) nodes.push(titleNode);
  }

  if (has.validUntil && validY !== undefined) {
    const validNode = validUntil(ctx, {
      id: "validUntil",
      value: data.validUntil,
      x: mainInnerX,
      y: validY,
      w: mainInnerW,
      fontSize: Math.round(w * 0.019) / Math.max(0.1, ctx.textScale),
      color: ctx.colors.text,
      background: withAlpha(ctx.colors.accent, 0.1),
      shape: "pill",
    });
    if (validNode) nodes.push(validNode);
  }

  // ── Dados auxiliares abaixo do ticket ────────────────────────────────────
  const detailsTop = cardBottom + g.gap;
  const detailsBottom = h - g.margin;
  const detailsGap = Math.round(g.gap * 0.8);
  const detailsHeight = Math.max(0, detailsBottom - detailsTop);
  const servicesW = has.services ? Math.round(g.contentW * 0.58) : 0;
  const detailX = has.services ? g.margin + servicesW + detailsGap : g.margin;
  const detailW = has.services ? g.contentW - servicesW - detailsGap : g.contentW;

  const taglineH = has.tagline ? Math.round(h * 0.045) : 0;
  const ctaH = has.cta ? Math.round(h * 0.055) : 0;
  const contactH = has.contacts ? Math.round(h * 0.05) : 0;
  const blocks: AnchorBlock[] = [];
  if (has.contacts) blocks.push({ key: "contacts", h: contactH, gap: g.gap });
  if (has.cta) blocks.push({ key: "cta", h: ctaH, gap: g.gap });
  if (has.tagline) blocks.push({ key: "tagline", h: taglineH, gap: g.gap });
  const anchors = anchorUp(detailsBottom, blocks);

  if (has.services) {
    let serviceRowH = Math.max(32, Math.round(w * 0.03));
    let serviceFontSize = Math.max(12, serviceRowH / (ctx.textScale * 1.55));
    let servicesY = detailsTop;
    if (sparseStory) {
      const maxRowHeight =
        services.length === 1 ? 360 : services.length === 2 ? 300 : services.length === 3 ? 220 : 180;
      const metrics = phase2SparseStoryServiceMetrics(ctx, services.length, detailsHeight, {
        minRowHeight: 80,
        maxRowHeight,
      });
      serviceRowH = metrics.rowHeight;
      serviceFontSize = metrics.fontSize;
      servicesY = detailsTop + Math.max(0, Math.round((detailsHeight - metrics.blockHeight) / 2));
    } else {
      const namedOnlyMetrics =
        ctx.format === "square" || ctx.format === "portrait"
          ? phase2NamedOnlyServiceMetrics(
              ctx,
              services,
              services.length > 4 ? detailsHeight - 8 : detailsHeight,
              {
                minRowHeight: services.length > 4 ? 30 : 40,
                maxRowHeight:
                  ctx.format === "portrait"
                    ? services.length > 4
                      ? 54
                      : [180, 140, 120, 108][services.length - 1]!
                    : services.length > 4
                      ? 37
                      : [160, 100, 84, 72][services.length - 1]!,
                maxFontSize: 34,
                hasPromo,
                hasValidUntil: has.validUntil,
              },
            )
          : undefined;
      if (namedOnlyMetrics) {
        serviceRowH = namedOnlyMetrics.rowHeight;
        serviceFontSize = namedOnlyMetrics.fontSize;
      } else if (ctx.format === "square" && services.length >= 1 && services.length <= 4) {
        const maxRowHeights = [120, 80, 56, 40];
        const metrics = phase2SparseServiceMetrics(ctx, services.length, detailsHeight, {
          minRowHeight: 40,
          maxRowHeight: maxRowHeights[services.length - 1]!,
        });
        serviceRowH = metrics.rowHeight;
        serviceFontSize = metrics.fontSize;
      }
    }
    const servicesNode = servicesList(ctx, {
      id: "services",
      items: services,
      x: g.margin,
      y: servicesY,
      w: servicesW,
      rowHeight: serviceRowH,
      fontSize: serviceFontSize,
      panel: true,
      background: ctx.colors.panel,
      color: ctx.colors.text,
      priceColor: ctx.colors.accent,
      accentColor: ctx.colors.accent,
      radius: Math.round(w * 0.022),
      align: ctx.align,
      divider: true,
    });
    if (servicesNode) nodes.push(servicesNode);
  }

  if (has.tagline) {
    const taglineNode = text(ctx, {
      id: "tagline",
      value: data.tagline,
      x: detailX,
      y: anchors.tagline ?? detailsBottom,
      w: detailW,
      h: taglineH,
      fontSize: Math.round(w * 0.022),
      role: "script",
      color: ctx.colors.muted,
      align: ctx.align,
      fit: true,
      minFontSize: 12,
      lineHeight: 1.25,
    });
    if (taglineNode) nodes.push(taglineNode);
  }
  if (has.cta) {
    const ctaNode = cta(ctx, {
      id: "cta",
      label: data.cta,
      x: detailX,
      y: anchors.cta ?? detailsBottom,
      w: detailW,
      h: ctaH,
      background: ctx.colors.accent,
      color: ctx.colors.accentInk,
      fontSize: Math.round(w * 0.024) / Math.max(0.1, ctx.textScale),
      radius: Math.round(ctaH * 0.22),
    });
    if (ctaNode) nodes.push(ctaNode);
  }
  if (has.contacts) {
    const parts = [data.whatsapp, data.instagram, data.address].filter(
      (part): part is string => Boolean(part?.trim())
    );
    const contactsNode = contact(ctx, {
      id: "contacts",
      parts: [fitSingleLine(parts.join("  ·  "), detailW, 14, 0.55)],
      x: detailX,
      y: anchors.contacts ?? detailsBottom,
      w: detailW,
      fontSize: Math.round(w * 0.021),
      color: ctx.colors.text,
      align: ctx.align,
    });
    if (contactsNode) nodes.push(contactsNode);
  }

  layers.push(vectorLayer(w, h, nodes));

  const textZone: Rect = {
    x: mainInnerX,
    y: cardY,
    w: mainInnerW,
    h: Math.max(80, Math.min(cardH, detailsBottom - cardY)),
  };
  return { layers, textZone, photoRect };
}

function fitSingleLine(value: string, width: number, minFontSize: number, charFactor: number): string {
  const maxChars = Math.max(4, Math.floor(Math.max(0, width - 8) / (minFontSize * charFactor)));
  return value.length > maxChars ? `${value.slice(0, maxChars - 1).trimEnd()}…` : value;
}



/** Converte a cor hexadecimal da paleta em rgba com alfa. */
function withAlpha(hex: string, alpha: number): string {
  const match = /^#([0-9A-Fa-f]{6})$/.exec(hex);
  if (!match) return hex;
  const value = parseInt(match[1], 16);
  return `rgba(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255}, ${alpha})`;
}
