import type { Layer, Rect } from "../../../_engine/types";
import { cta, logo, qr, shape, text, validUntil } from "../../primitives";
import { anchorUp, geoFor, photoLayers, vectorLayer, type AnchorBlock } from "../kit";
import type { LayoutArgs, LayoutResult } from "../types";
import {
  phase3AllocateServices,
  phase3BackgroundLayers,
  phase3ContactsNode,
  phase3FrameNodes,
  phase3Headline,
  phase3Presence,
  phase3PromoNode,
  phase3Services,
  phase3ServicesNode,
} from "./_common";

/**
 * Família "Ribbon editorial": uma faixa diagonal de destaque organiza a
 * chamada em display. A foto, quando enviada, ocupa o lado oposto da fita;
 * serviços e contato continuam em uma coluna editorial limpa.
 */
export function buildRibbonEditorial(args: LayoutArgs): LayoutResult {
  const { ctx, data, photo, treatment, scrim } = args;
  const { w, h } = ctx.canvas;
  const g = geoFor(ctx.format, w, h, ctx.density, { gapFactor: 0.026 });
  const gap = Math.round(g.gap * ctx.style.spacing);
  const has = phase3Presence(args);
  const services = phase3Services(data);
  const layers: Layer[] = [...phase3BackgroundLayers(ctx)];
  const nodes: unknown[] = [...phase3FrameNodes(ctx, { defaultFrame: "double" })];

  const margin = g.margin;
  const contentW = g.contentW;
  const contentBottom = h - margin;
  const qrSize = has.qr ? Math.round(w * (ctx.format === "story" ? 0.105 : 0.095)) : 0;
  const logoSize = Math.round(w * (ctx.format === "story" ? 0.08 : 0.074));
  const nameH = Math.round(h * 0.03);
  const headerH = Math.max(has.qr ? qrSize : 0, has.logo ? logoSize : 0, has.businessName ? nameH : 0);
  const headerY = margin;

  if (has.logo) {
    const node = logo(ctx, {
      id: "logo",
      src: data.logoUrl,
      name: data.businessName,
      x: margin,
      y: headerY,
      size: logoSize,
      shape: data.logoShape,
      plateColor: "rgba(255,255,255,0.94)",
      monogramBg: ctx.colors.accent,
      monogramColor: ctx.colors.accentInk,
    });
    if (node) nodes.push(node);
  }
  if (has.businessName) {
    const nameX = has.logo ? margin + logoSize + Math.round(gap * 0.42) : margin;
    const reserved = (has.logo ? logoSize + Math.round(gap * 0.42) : 0) + (has.qr ? qrSize + gap : 0);
    const node = text(ctx, {
      id: "businessName",
      value: data.businessName,
      x: nameX,
      y: headerY + Math.round(Math.max(0, logoSize - nameH) / 2),
      w: Math.max(80, contentW - reserved),
      h: nameH,
      fontSize: Math.round(w * 0.023),
      role: "heading",
      fontWeight: 700,
      color: ctx.colors.text,
      align: ctx.align,
      fit: true,
      minFontSize: 13,
      lineHeight: 1.1,
    });
    if (node) nodes.push(node);
  }
  if (has.qr) {
    const node = qr(ctx, {
      id: "qr",
      value: data.qr,
      x: margin + contentW - qrSize,
      y: headerY,
      size: qrSize,
      radius: Math.round(ctx.style.radius * 0.6),
    });
    if (node) nodes.push(node);
  }

  const bodyTop = headerY + headerH + gap;

  const contactH = Math.round(h * 0.043);
  const ctaH = Math.round(h * (ctx.format === "story" ? 0.06 : 0.066));
  const validH = Math.round(h * 0.043);
  const footerBlocks: AnchorBlock[] = [];
  if (has.contacts) footerBlocks.push({ key: "contacts", h: contactH, gap });
  if (has.cta) footerBlocks.push({ key: "cta", h: ctaH, gap });
  if (has.validUntil) footerBlocks.push({ key: "validUntil", h: validH, gap });
  const anchors = anchorUp(contentBottom, footerBlocks);
  const footerTop = Math.min(
    ...Object.values(anchors).filter((value): value is number => typeof value === "number"),
    contentBottom,
  );

  const baseUpperH = Math.round(
    h * (ctx.format === "story" ? 0.225 : ctx.format === "portrait" ? 0.235 : 0.245),
  );
  const baseTaglineH = Math.round(h * (ctx.format === "story" ? 0.052 : 0.058));
  const preferredServicesY = bodyTop + baseUpperH + gap + baseTaglineH + gap;
  const serviceAllocation = has.services
    ? phase3AllocateServices(ctx, {
        count: services.length,
        preferredY: preferredServicesY,
        footerTop,
        gap,
        panel: true,
      })
    : null;
  const upperH = Math.max(1, baseUpperH - (serviceAllocation?.reduction ?? 0));
  const taglineH = baseTaglineH;
  const ribbon = shape(ctx, {
    id: "editorial-ribbon",
    x: -Math.round(w * 0.08),
    y: bodyTop - Math.round(h * 0.018),
    w: w + Math.round(w * 0.16),
    h: upperH + Math.round(h * 0.04),
    background: ctx.colors.accent,
    radius: Math.min(ctx.style.radius, Math.round(h * 0.018)),
    rotate: ctx.format === "square" ? -4 : -3,
  });
  if (ribbon) nodes.push(ribbon);

  const hasPhoto = Boolean(photo) && treatment !== "none";
  const headlineW = hasPhoto ? Math.round(contentW * 0.59) : Math.round(contentW * 0.68);
  const headlineH = Math.round(upperH * 0.62);
  const headlineX = margin + Math.round(w * 0.025);
  const headlineY = bodyTop + Math.round(h * 0.022);
  let photoRect: Rect | undefined;
  if (hasPhoto && photo) {
    const photoW = contentW - headlineW - gap;
    photoRect = {
      x: margin + headlineW + gap,
      y: bodyTop + Math.round(h * 0.012),
      w: photoW,
      h: Math.round(upperH * 0.84),
    };
    layers.push(...photoLayers(ctx, photo, treatment, scrim, photoRect, { direction: "none", edgeFade: true }));
  }
  if (has.headline) {
    const node = phase3Headline(ctx, {
      id: "headline",
      value: data.headline,
      highlight: data.highlight,
      x: headlineX,
      y: headlineY,
      w: headlineW,
      h: headlineH,
      fontSize: Math.round(w * (ctx.format === "story" ? 0.084 : 0.09)),
      color: ctx.colors.accentInk,
      highlightColor: ctx.colors.panel,
      align: ctx.align,
      minFontSize: 18,
      lineHeight: 1.03,
    });
    if (node) nodes.push(node);
  }

  if (has.promo) {
    const promoH = Math.round(h * (ctx.format === "story" ? 0.05 : 0.058));
    const promoW = hasPhoto
      ? Math.round(headlineW * 0.72)
      : Math.round(contentW * 0.27);
    const promoX = hasPhoto ? headlineX : margin + contentW - promoW;
    const promoY = hasPhoto
      ? headlineY + headlineH + Math.round(gap * 0.45)
      : bodyTop + Math.round(upperH * 0.22);
    const node = phase3PromoNode(ctx, data, {
      x: promoX,
      y: promoY,
      w: promoW,
      h: promoH,
      fontSize: Math.round(Math.min(25, promoH * 0.3)),
      background: ctx.colors.panel,
      color: ctx.colors.text,
    });
    if (node) nodes.push(node);
  }

  const taglineY = bodyTop + upperH + gap;
  if (has.tagline) {
    const node = text(ctx, {
      id: "tagline",
      value: data.tagline,
      x: margin,
      y: taglineY,
      w: contentW,
      h: taglineH,
      fontSize: Math.round(w * 0.022),
      role: "body",
      color: ctx.colors.muted,
      align: ctx.align,
      fit: true,
      minFontSize: 12,
      lineHeight: 1.25,
    });
    if (node) nodes.push(node);
  }

  const servicesY = serviceAllocation?.y ?? taglineY + taglineH + gap;
  if (has.services && services.length && serviceAllocation) {
    const node = phase3ServicesNode(ctx, {
      items: services,
      x: margin,
      y: servicesY,
      w: contentW,
      availableHeight: serviceAllocation.availableHeight,
      panel: true,
      divider: true,
    });
    if (node) nodes.push(node);
  }

  if (has.contacts) {
    const node = phase3ContactsNode(ctx, data, {
      x: margin,
      y: anchors.contacts ?? contentBottom,
      w: contentW,
      fontSize: Math.round(w * 0.02),
    });
    if (node) nodes.push(node);
  }
  if (has.cta) {
    const node = cta(ctx, {
      id: "cta",
      label: data.cta,
      x: margin,
      y: anchors.cta ?? contentBottom,
      w: contentW,
      h: ctaH,
      background: ctx.colors.accent,
      color: ctx.colors.accentInk,
      fontSize: Math.round(w * 0.022) / Math.max(0.1, ctx.textScale),
      radius: Math.min(ctx.style.radius, Math.round(ctaH * 0.24)),
    });
    if (node) nodes.push(node);
  }
  if (has.validUntil) {
    const node = validUntil(ctx, {
      id: "validUntil",
      value: data.validUntil,
      x: margin,
      y: anchors.validUntil ?? contentBottom,
      w: contentW,
      fontSize: Math.round(w * 0.019) / Math.max(0.1, ctx.textScale),
      color: ctx.colors.text,
      background: ctx.colors.panel,
      shape: "pill",
    });
    if (node) nodes.push(node);
  }

  layers.push(vectorLayer(w, h, nodes));
  return {
    layers,
    textZone: {
      x: margin,
      y: headlineY,
      w: contentW,
      h: Math.max(80, Math.min(h - headlineY, headlineH + taglineH)),
    },
    ...(photoRect ? { photoRect } : {}),
  };
}
