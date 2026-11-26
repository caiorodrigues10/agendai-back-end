import type { Layer, Rect } from "../../../_engine/types";
import {
  contact,
  cta,
  headline,
  logo,
  promoLabel,
  qr,
  servicesList,
  servicesListHeight,
  shape,
  text,
  validUntil,
} from "../../primitives";
import { anchorUp, geoFor, motifNodes, photoLayers, present, vectorLayer, type AnchorBlock } from "../kit";
import { phase2NamedOnlyServiceMetrics, phase2SparseServiceMetrics } from "./_common";
import type { LayoutArgs, LayoutResult } from "../types";

/**
 * Família "Editorial": fotografia editorial no topo, título em grande e uma
 * coluna lateral opcional para serviços. A faixa inferior é ancorada no
 * rodapé e só existe para os dados realmente preenchidos.
 */
export function buildEditorial(args: LayoutArgs): LayoutResult {
  const { ctx, data, photo, treatment, scrim, motif } = args;
  const { w, h } = ctx.canvas;
  const g = geoFor(ctx.format, w, h, ctx.density);
  const layers: Layer[] = [];
  const nodes: unknown[] = [];

  const services = Array.isArray(data.services)
    ? data.services.filter((item) => Boolean(item?.name?.trim())).slice(0, 8)
    : [];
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
  /**
   * Em conteúdo apenas nominal (sem preço, promoção ou validade), os mesmos
   * elementos reais precisam ocupar melhor a composição. O modo comercial
   * preserva as dimensões originais para não alterar famílias com oferta.
   */
  const denseOwnerContent =
    services.length > 0 &&
    services.every((item) => item.price === null || item.price === undefined) &&
    !hasPromo &&
    !has.validUntil;

  const photoRatio = ctx.format === "portrait" ? 0.43 : 0.4;
  const photoBottom = Math.round(h * photoRatio);
  let photoRect: Rect = { x: 0, y: 0, w, h: photoBottom };
  if (treatment === "circle") {
    const diameter = Math.round(Math.min(w * 0.58, photoBottom * 0.82));
    photoRect = {
      x: Math.round((w - diameter) / 2),
      y: Math.round((photoBottom - diameter) / 2),
      w: diameter,
      h: diameter,
    };
  }
  if (photo && treatment !== "none") {
    layers.push(...photoLayers(ctx, photo, treatment, scrim, photoRect, { direction: "down" }));
  }
  nodes.push(...motifNodes(ctx, motif, w, h));

  nodes.push(
    shape(ctx, {
      id: "editorial-paper",
      x: 0,
      y: photoBottom,
      w,
      h: h - photoBottom,
      background: ctx.colors.bg,
    })
  );

  // ── Marca e QR sobre a fotografia ────────────────────────────────────────
  const qrSize = has.qr ? Math.round(w * (denseOwnerContent ? 0.14 : 0.12)) : 0;
  const logoSize = Math.round(w * 0.085);
  const nameH = Math.round(h * 0.035);
  const headerH = Math.max(has.qr ? qrSize : 0, has.logo ? logoSize : 0, has.businessName ? nameH : 0);
  const headerY = g.margin;
  const headerRight = g.margin + g.contentW;

  if (has.logo || has.businessName || has.qr) {
    const surface = shape(ctx, {
      id: "editorial-header-surface",
      x: g.margin - Math.round(w * 0.01),
      y: headerY - Math.round(w * 0.01),
      w: g.contentW + Math.round(w * 0.02),
      h: headerH + Math.round(w * 0.02),
      background: ctx.colors.panel,
      opacity: 0.86,
      radius: Math.round(w * 0.02),
    });
    if (surface) nodes.push(surface);
  }
  if (has.logo) {
    const logoNode = logo(ctx, {
      id: "logo",
      src: data.logoUrl,
      name: data.businessName,
      x: g.margin,
      y: headerY,
      size: logoSize,
      shape: data.logoShape,
      plateColor: "rgba(255,255,255,0.94)",
      monogramBg: ctx.colors.accent,
      monogramColor: ctx.colors.accentInk,
    });
    if (logoNode) nodes.push(logoNode);
  }
  if (has.businessName) {
    const nameX = has.logo ? g.margin + logoSize + Math.round(g.gap * 0.45) : g.margin;
    const nameW = Math.max(
      40,
      g.contentW -
        (has.logo ? logoSize + Math.round(g.gap * 0.45) : 0) -
        (has.qr ? qrSize + g.gap : 0)
    );
    const nameNode = text(ctx, {
      id: "businessName",
      value: data.businessName,
      x: nameX,
      y: headerY + Math.round(Math.max(0, logoSize - nameH) / 2),
      w: nameW,
      h: nameH,
      fontSize: Math.round(w * 0.026),
      role: "heading",
      fontWeight: 700,
      color: ctx.colors.text,
      align: ctx.align,
      fit: true,
      minFontSize: 13,
      lineHeight: 1.1,
    });
    if (nameNode) nodes.push(nameNode);
  }
  if (has.qr) {
    const qrNode = qr(ctx, {
      id: "qr",
      value: data.qr,
      x: headerRight - qrSize,
      y: headerY,
      size: qrSize,
      radius: Math.round(w * 0.012),
    });
    if (qrNode) nodes.push(qrNode);
  }

  // ── Colunas do corpo ─────────────────────────────────────────────────────
  const contentTop = photoBottom + g.gap;
  const columnGap = Math.round(g.gap * 0.8);
  const leftW = has.services ? Math.round(g.contentW * 0.56) : g.contentW;
  const rightX = g.margin + leftW + columnGap;
  const rightW = g.contentW - leftW - columnGap;

  const contactH = Math.round(h * (ctx.format === "story" ? 0.05 : 0.05));
  const ctaH = Math.round(h * (ctx.format === "story" ? 0.06 : 0.06));
  const validH = Math.round(h * (ctx.format === "story" ? 0.04 : 0.04));

  const blocks: AnchorBlock[] = [];
  if (has.contacts) blocks.push({ key: "contacts", h: contactH, gap: g.gap });
  if (has.cta) blocks.push({ key: "cta", h: ctaH, gap: g.gap });
  if (has.validUntil) blocks.push({ key: "validUntil", h: validH, gap: g.gap });
  const bottom = h - g.margin;
  const anchors = anchorUp(bottom, blocks);
  const stackTop = anchors.validUntil ?? anchors.cta ?? anchors.contacts ?? bottom;

  const headlineH = has.headline
    ? Math.round(
        h *
          (denseOwnerContent
            ? ctx.format === "story"
              ? 0.135
              : ctx.format === "portrait"
                ? 0.14
                : 0.145
            : ctx.format === "story"
              ? 0.115
              : ctx.format === "portrait"
                ? 0.125
                : 0.13),
      )
    : 0;
  const taglineH = has.tagline ? Math.round(h * (denseOwnerContent ? 0.055 : 0.05)) : 0;
  const promoH = hasPromo ? Math.round(h * 0.055) : 0;
  const bodyGap = Math.round(g.gap * 0.5);
  const bodyLimit = stackTop - Math.round(g.gap * 0.65);

  let cursor = contentTop;
  if (has.headline) {
    const headlineNode = headline(ctx, {
      id: "headline",
      value: data.headline,
      highlight: data.highlight,
      x: g.margin,
      y: cursor,
      w: leftW,
      h: headlineH,
      fontSize: Math.round(w * (denseOwnerContent ? 0.102 : 0.092)),
      color: ctx.colors.text,
      highlightColor: ctx.colors.accent,
      align: ctx.align,
      fit: true,
      minFontSize: 16,
      lineHeight: 1.04,
    });
    if (headlineNode) nodes.push(headlineNode);
    cursor += headlineH + bodyGap;
  }
  if (has.tagline) {
    const taglineNode = text(ctx, {
      id: "tagline",
      value: data.tagline,
      x: g.margin,
      y: cursor,
      w: leftW,
      h: taglineH,
      fontSize: Math.round(w * (denseOwnerContent ? 0.025 : 0.023)),
      role: "script",
      color: ctx.colors.muted,
      align: ctx.align,
      fit: true,
      minFontSize: 12,
      lineHeight: 1.25,
    });
    if (taglineNode) nodes.push(taglineNode);
    cursor += taglineH + bodyGap;
  }
  if (hasPromo) {
    nodes.push(
      shape(ctx, {
        id: "promo-surface",
        x: g.margin,
        y: cursor,
        w: leftW,
        h: promoH,
        background: ctx.colors.accent,
        radius: promoH,
      })
    );
    const promoNode = text(ctx, {
      id: "promo",
      value: promoText,
      x: g.margin + Math.round(promoH * 0.45),
      y: cursor + Math.round(promoH * 0.12),
      w: leftW - Math.round(promoH * 0.9),
      h: Math.round(promoH * 0.76),
      fontSize: Math.round(promoH * 0.4),
      role: "heading",
      fontWeight: 800,
      color: ctx.colors.accentInk,
      align: "center",
      fit: true,
      minFontSize: 12,
      lineHeight: 1.05,
    });
    if (promoNode) nodes.push(promoNode);
  }

  if (has.services) {
    let serviceRowH = Math.max(30, Math.round(w * 0.028));
    let serviceFontSize = Math.max(12, serviceRowH / (ctx.textScale * 1.55));
    const namedOnlyMaxRowHeight =
      ctx.format === "story"
        ? services.length > 4
          ? 110
          : [220, 180, 160, 170][services.length - 1]!
        : ctx.format === "portrait"
          ? services.length > 4
            ? 80
            : [180, 140, 120, 100][services.length - 1]!
          : services.length > 4
            ? 65
            : [140, 110, 95, 80][services.length - 1]!;
    const namedOnlyMetrics = phase2NamedOnlyServiceMetrics(
      ctx,
      services,
      bodyLimit - contentTop,
      {
        minRowHeight: services.length > 4 ? 30 : 44,
        maxRowHeight: namedOnlyMaxRowHeight,
        maxFontSize: services.length > 4 ? 26 : 34,
        hasPromo,
        hasValidUntil: has.validUntil,
      },
    );
    if (namedOnlyMetrics) {
      serviceRowH = namedOnlyMetrics.rowHeight;
      serviceFontSize = namedOnlyMetrics.fontSize;
    } else if (services.length >= 1 && services.length <= 4) {
      const maxRowHeight =
        ctx.format === "story"
          ? [220, 160, 150, 160][services.length - 1]!
          : ctx.format === "portrait"
            ? [180, 120, 100, 90][services.length - 1]!
            : [140, 92, 72, 72][services.length - 1]!;
      const metrics = phase2SparseServiceMetrics(
        ctx,
        services.length,
        bodyLimit - contentTop,
        { minRowHeight: 44, maxRowHeight },
      );
      serviceRowH = metrics.rowHeight;
      serviceFontSize = metrics.fontSize;
    }
    const servicesNode = servicesList(ctx, {
      id: "services",
      items: services,
      x: rightX,
      y: contentTop,
      w: rightW,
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

  // ── Rodapé ───────────────────────────────────────────────────────────────
  if (has.contacts) {
    const parts = [data.whatsapp, data.instagram, data.address].filter(
      (part): part is string => Boolean(part?.trim())
    );
    const contactsNode = contact(ctx, {
      id: "contacts",
      parts: [fitSingleLine(parts.join("  ·  "), g.contentW, 14, 0.55)],
      x: g.margin,
      y: anchors.contacts ?? bottom,
      w: g.contentW,
      fontSize: Math.round(w * (denseOwnerContent ? 0.024 : 0.022)),
      color: ctx.colors.text,
      align: ctx.align,
    });
    if (contactsNode) nodes.push(contactsNode);
  }
  if (has.cta) {
    const ctaNode = cta(ctx, {
      id: "cta",
      label: data.cta,
      x: g.margin,
      y: anchors.cta ?? bottom,
      w: g.contentW,
      h: ctaH,
      background: ctx.colors.accent,
      color: ctx.colors.accentInk,
      fontSize: Math.round(w * 0.024) / Math.max(0.1, ctx.textScale),
      radius: Math.round(ctaH * 0.2),
    });
    if (ctaNode) nodes.push(ctaNode);
  }
  if (has.validUntil) {
    const validNode = validUntil(ctx, {
      id: "validUntil",
      value: data.validUntil,
      x: g.margin,
      y: anchors.validUntil ?? bottom,
      w: g.contentW,
      fontSize: Math.round(w * 0.021) / Math.max(0.1, ctx.textScale),
      color: ctx.colors.text,
      background: ctx.colors.panel,
      shape: "pill",
    });
    if (validNode) nodes.push(validNode);
  }

  layers.push(vectorLayer(w, h, nodes));

  const textZone: Rect = {
    x: g.margin,
    y: contentTop,
    w: g.contentW,
    h: Math.max(80, Math.min(Math.max(0, bodyLimit - contentTop), h - contentTop)),
  };
  return { layers, textZone, photoRect };
}

function fitSingleLine(value: string, width: number, minFontSize: number, charFactor: number): string {
  const maxChars = Math.max(4, Math.floor(Math.max(0, width - 8) / (minFontSize * charFactor)));
  return value.length > maxChars ? `${value.slice(0, maxChars - 1).trimEnd()}…` : value;
}


