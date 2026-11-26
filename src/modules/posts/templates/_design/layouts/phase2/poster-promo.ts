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
import {
  phase2NamedOnlyServiceMetrics,
  phase2SparseStoryServiceMetrics,
} from "./_common";
import type { LayoutArgs, LayoutResult } from "../types";

/**
 * Família "Poster Promo": uma grande área visual concentra a oferta. Quando
 * não existe promoção, a headline do dono ocupa essa mesma área — nenhum
 * número ou texto de exemplo é inventado.
 */
export function buildPosterPromo(args: LayoutArgs): LayoutResult {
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

  const photoRect: Rect = { x: 0, y: 0, w, h };
  if (photo && treatment !== "none") {
    layers.push(...photoLayers(ctx, photo, treatment, scrim, photoRect, { direction: "down" }));
  }
  nodes.push(...motifNodes(ctx, motif, w, h));

  // ── Cabeçalho da marca ───────────────────────────────────────────────────
  const qrSize = has.qr ? Math.round(w * 0.13) : 0;
  const logoSize = Math.round(w * 0.09);
  const nameH = Math.round(h * 0.035);
  const headerH = Math.max(has.qr ? qrSize : 0, has.logo ? logoSize : 0, has.businessName ? nameH : 0);
  const headerY = g.margin;
  const headerRight = g.margin + g.contentW;

  if (has.logo || has.businessName || has.qr) {
    const headerSurface = shape(ctx, {
      id: "poster-header-surface",
      x: g.margin - Math.round(w * 0.012),
      y: headerY - Math.round(w * 0.012),
      w: g.contentW + Math.round(w * 0.024),
      h: headerH + Math.round(w * 0.024),
      background: ctx.colors.panel,
      opacity: 0.86,
      radius: Math.round(w * 0.022),
    });
    if (headerSurface) nodes.push(headerSurface);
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

  // ── Pilha inferior + área visual da oferta ───────────────────────────────
  // A pilha é calculada antes da oferta para que a área útil do story possa
  // ser distribuída entre a circle e a lista, sem deixar um vazio central.
  const contactH = Math.round(h * (ctx.format === "story" ? 0.055 : 0.05));
  const ctaH = Math.round(h * (ctx.format === "story" ? 0.065 : 0.06));
  const validH = Math.round(h * (ctx.format === "story" ? 0.045 : 0.04));
  const taglineH = Math.round(h * (ctx.format === "story" ? 0.05 : 0.045));

  const blocks: AnchorBlock[] = [];
  if (has.contacts) blocks.push({ key: "contacts", h: contactH, gap: g.gap });
  if (has.cta) blocks.push({ key: "cta", h: ctaH, gap: g.gap });
  if (has.validUntil) blocks.push({ key: "validUntil", h: validH, gap: g.gap });
  if (has.tagline) blocks.push({ key: "tagline", h: taglineH, gap: g.gap });
  const bottom = h - g.margin;
  const anchors = anchorUp(bottom, blocks);
  const lowerTop = blocks.length ? Math.min(...Object.values(anchors)) : bottom;

  const visualTop = headerY + headerH + g.gap;
  const visualGap = Math.round(g.gap * 0.75);
  const hasCircle = hasPromo || has.headline;
  const sparseStory =
    ctx.format === "story" && has.services && services.length >= 1 && services.length <= 4;
  const titleH = hasPromo && has.headline
    ? Math.round(h * (sparseStory ? 0.105 : ctx.format === "story" ? 0.115 : 0.085))
    : 0;
  const availableVisualH = Math.max(240, lowerTop - g.gap - visualTop);

  // No story sparse, a oferta ocupa o topo da área livre e a lista de serviços
  // usa toda a largura abaixo dela. Isso evita a coluna estreita que deixava
  // a maior parte do story vazia nos formatos de 1–4 serviços.
  let circleSize = Math.min(
    Math.round(h * 0.28),
    Math.round(g.contentW * (sparseStory ? 0.38 : 0.42))
  );
  if (sparseStory) {
    circleSize = Math.min(
      Math.round(availableVisualH * 0.4),
      Math.round(g.contentW * 0.38)
    );
  }

  const offerH = hasCircle ? Math.max(circleSize, titleH) : 0;
  const servicesAvailableH = sparseStory
    ? Math.max(220, availableVisualH - offerH - visualGap)
    : availableVisualH;
  let serviceRowH = Math.max(32, Math.round(w * 0.03));
  let serviceFontSize = Math.max(12, serviceRowH / (ctx.textScale * 1.55));
  if (sparseStory && has.services) {
    const maxRowHeight =
      services.length === 1 ? 360 : services.length === 2 ? 300 : services.length === 3 ? 220 : 180;
    const metrics = phase2SparseStoryServiceMetrics(ctx, services.length, servicesAvailableH, {
      minRowHeight: 76,
      maxRowHeight,
    });
    serviceRowH = metrics.rowHeight;
    serviceFontSize = metrics.fontSize;
  } else if (has.services) {
    const namedOnlyMetrics = phase2NamedOnlyServiceMetrics(
      ctx,
      services,
      servicesAvailableH,
      {
        minRowHeight: services.length > 4 ? 30 : 44,
        maxRowHeight:
          services.length > 4 ? 50 : [180, 120, 100, 90][services.length - 1]!,
        maxFontSize: 34,
        hasPromo,
        hasValidUntil: has.validUntil,
      },
    );
    if (namedOnlyMetrics) {
      serviceRowH = namedOnlyMetrics.rowHeight;
      serviceFontSize = namedOnlyMetrics.fontSize;
    }
  }

  const servicesH = has.services
    ? servicesListHeight(services.length, { rowHeight: serviceRowH, panel: true })
    : 0;
  const rightH = (hasPromo && has.headline ? titleH : 0) + servicesH + (titleH && servicesH ? visualGap : 0);
  const visualH = sparseStory
    ? offerH + (servicesH ? visualGap + servicesH : 0)
    : hasCircle
      ? Math.max(circleSize, rightH)
      : servicesH;
  const visualY = sparseStory
    ? visualTop + Math.max(0, Math.round((availableVisualH - visualH) / 2))
    : visualTop;

  if (visualH > 0) {
    const visualSurface = shape(ctx, {
      id: "poster-visual-surface",
      x: g.margin,
      y: visualY,
      w: g.contentW,
      h: visualH,
      background: ctx.colors.panel,
      opacity: 0.9,
      radius: Math.round(w * 0.026),
    });
    if (visualSurface) nodes.push(visualSurface);
  }

  const rightX = g.margin + (hasCircle ? circleSize + visualGap : 0);
  const rightW = g.contentW - (hasCircle ? circleSize + visualGap : 0);

  if (hasCircle) {
    const circleX = g.margin;
    const circleY = sparseStory
      ? visualY
      : visualTop + Math.round((visualH - circleSize) / 2);
    nodes.push(
      shape(ctx, {
        id: hasPromo ? "promo-surface" : "headline-surface",
        x: circleX,
        y: circleY,
        w: circleSize,
        h: circleSize,
        background: ctx.colors.accent,
        radius: 999,
      })
    );

    if (hasPromo) {
      const promoNode = text(ctx, {
        id: "promo",
        value: promoText,
        x: circleX + Math.round(circleSize * 0.09),
        y: circleY + Math.round(circleSize * 0.09),
        w: Math.round(circleSize * 0.82),
        h: Math.round(circleSize * 0.82),
        fontSize: Math.round(circleSize * 0.3),
        role: "heading",
        fontWeight: 900,
        color: ctx.colors.accentInk,
        align: "center",
        fit: true,
        minFontSize: 14,
        lineHeight: 1.02,
      });
      if (promoNode) nodes.push(promoNode);
    } else if (has.headline) {
      // Sem promoção, a headline do dono é o próprio elemento visual do poster.
      const fallbackNode = headline(ctx, {
        id: "headline",
        value: data.headline,
        highlight: data.highlight,
        x: circleX + Math.round(circleSize * 0.09),
        y: circleY + Math.round(circleSize * 0.09),
        w: Math.round(circleSize * 0.82),
        h: Math.round(circleSize * 0.82),
        fontSize: Math.round(circleSize * 0.19),
        color: ctx.colors.accentInk,
        highlightColor: ctx.colors.accentInk,
        align: "center",
        fit: true,
        minFontSize: 16,
        lineHeight: 1.04,
      });
      if (fallbackNode) nodes.push(fallbackNode);
    }
  }

  // Quando há promoção, a headline fica ao lado da oferta. Sem promoção ela
  // já foi composta dentro do círculo e não é duplicada.
  if (hasPromo && has.headline) {
    const titleNode = headline(ctx, {
      id: "headline",
      value: data.headline,
      highlight: data.highlight,
      x: rightX,
      y: visualY,
      w: rightW,
      h: titleH,
      fontSize: Math.round(w * 0.07),
      color: ctx.colors.text,
      highlightColor: ctx.colors.accent,
      align: ctx.align,
      fit: true,
      minFontSize: 16,
      lineHeight: 1.05,
    });
    if (titleNode) nodes.push(titleNode);
  }

  if (has.services) {
    const servicesNode = servicesList(ctx, {
      id: "services",
      items: services,
      x: sparseStory ? g.margin : rightX,
      y: sparseStory
        ? visualY + offerH + visualGap
        : visualTop + (hasPromo && has.headline ? titleH + visualGap : 0),
      w: sparseStory ? g.contentW : rightW,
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

  // ── Pilha inferior ────────────────────────────────────────────────────────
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
      fontSize: Math.round(w * 0.022),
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
      radius: Math.round(ctaH * 0.24),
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

  if (has.tagline) {
    const taglineNode = text(ctx, {
      id: "tagline",
      value: data.tagline,
      x: g.margin,
      y: anchors.tagline ?? bottom,
      w: g.contentW,
      h: taglineH,
      fontSize: Math.round(w * 0.022),
      role: "body",
      color: ctx.colors.muted,
      align: ctx.align,
      fit: true,
      minFontSize: 12,
      lineHeight: 1.25,
    });
    if (taglineNode) nodes.push(taglineNode);
  }

  layers.push(vectorLayer(w, h, nodes));

  const textZone: Rect = {
    x: g.margin,
    y: Math.min(visualTop, headerY),
    w: g.contentW,
    h: Math.max(80, Math.min(h - Math.min(visualTop, headerY), bottom - Math.min(visualTop, headerY))),
  };
  return { layers, textZone, photoRect };
}

function fitSingleLine(value: string, width: number, minFontSize: number, charFactor: number): string {
  const maxChars = Math.max(4, Math.floor(Math.max(0, width - 8) / (minFontSize * charFactor)));
  return value.length > maxChars ? `${value.slice(0, maxChars - 1).trimEnd()}…` : value;
}


