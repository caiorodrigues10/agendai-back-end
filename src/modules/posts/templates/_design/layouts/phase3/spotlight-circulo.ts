import type { Layer, Rect } from "../../../_engine/types";
import { cta, logo, qr, text, validUntil } from "../../primitives";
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
  phase3Surface,
} from "./_common";

/**
 * Família "Spotlight circular": um foco geométrico (ou foto circular do
 * dono) ancora a chamada; serviços e contato permanecem em faixas limpas
 * abaixo do foco.
 */
export function buildSpotlightCirculo(args: LayoutArgs): LayoutResult {
  const { ctx, data, photo, treatment, scrim } = args;
  const { w, h } = ctx.canvas;
  const g = geoFor(ctx.format, w, h, ctx.density, { gapFactor: 0.025 });
  const gap = Math.round(g.gap * ctx.style.spacing);
  const has = phase3Presence(args);
  const services = phase3Services(data);
  const layers: Layer[] = [...phase3BackgroundLayers(ctx)];
  const nodes: unknown[] = [...phase3FrameNodes(ctx, { defaultFrame: "line" })];

  const margin = g.margin;
  const contentW = g.contentW;
  const contentBottom = h - margin;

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
  const qrSize = has.qr ? Math.round(w * (ctx.format === "story" ? 0.105 : 0.095)) : 0;
  const logoSize = Math.round(w * (ctx.format === "story" ? 0.078 : 0.072));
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
  const baseDiameter = Math.round(
    Math.min(contentW * 0.58, h * (ctx.format === "story" ? 0.23 : ctx.format === "portrait" ? 0.225 : 0.22)),
  );
  const baseHeadlineH = Math.round(h * (ctx.format === "story" ? 0.135 : 0.145));
  const baseTaglineH = Math.round(h * (ctx.format === "story" ? 0.052 : 0.058));
  const taglineGap = Math.round(gap * 0.55);
  const preferredServicesY =
    bodyTop + baseDiameter + gap + baseHeadlineH + taglineGap + baseTaglineH + gap;
  const firstAllocation = has.services
    ? phase3AllocateServices(ctx, {
        count: services.length,
        preferredY: preferredServicesY,
        footerTop,
        gap,
        panel: true,
      })
    : null;
  const reduction = firstAllocation?.reduction ?? 0;
  const headlineH = Math.max(64, baseHeadlineH - Math.round(reduction * 0.3));
  const taglineH = Math.max(34, baseTaglineH - Math.round(reduction * 0.15));
  const diameterForTarget = firstAllocation
    ? firstAllocation.y -
      bodyTop -
      gap -
      headlineH -
      taglineGap -
      taglineH -
      gap
    : baseDiameter;
  const diameter = Math.max(72, Math.min(baseDiameter, Math.round(diameterForTarget)));
  const circleX = Math.round((w - diameter) / 2);
  const circleY = bodyTop;
  const hasPhoto = Boolean(photo) && treatment !== "none";
  let photoRect: Rect | undefined;

  // Halos procedurais: o foco existe mesmo sem foto do dono.
  const outer = phase3Surface(ctx, "spotlight-outer", {
    x: circleX - Math.round(diameter * 0.08),
    y: circleY - Math.round(diameter * 0.08),
    w: Math.round(diameter * 1.16),
    h: Math.round(diameter * 1.16),
  }, {
    radius: 999,
    background: "transparent",
    border: `${Math.max(3, Math.round(w * 0.005))} solid ${ctx.colors.accent}`,
    opacity: 0.28,
  });
  const inner = phase3Surface(ctx, "spotlight-inner", {
    x: circleX,
    y: circleY,
    w: diameter,
    h: diameter,
  }, {
    radius: 999,
    background: ctx.colors.panel,
    border: `${Math.max(2, Math.round(w * 0.003))} solid ${ctx.colors.accent}`,
    opacity: hasPhoto ? 0.18 : 0.72,
  });
  if (outer) nodes.push(outer);
  if (inner) nodes.push(inner);

  if (hasPhoto && photo) {
    photoRect = { x: circleX, y: circleY, w: diameter, h: diameter };
    layers.push(...photoLayers(ctx, photo, "circle", scrim, photoRect, { direction: "none" }));
  }

  if (has.promo) {
    const promoW = Math.min(Math.round(w * 0.32), Math.round(diameter * 0.7));
    const promoH = Math.round(h * (ctx.format === "story" ? 0.055 : 0.065));
    const node = phase3PromoNode(ctx, data, {
      x: margin + contentW - promoW,
      y: bodyTop + Math.round(diameter * 0.08),
      w: promoW,
      h: promoH,
      fontSize: Math.round(Math.min(25, promoH * 0.3)),
    });
    if (node) nodes.push(node);
  }

  const headlineY = circleY + diameter + gap;
  if (has.headline) {
    const node = phase3Headline(ctx, {
      id: "headline",
      value: data.headline,
      highlight: data.highlight,
      x: margin,
      y: headlineY,
      w: contentW,
      h: headlineH,
      fontSize: Math.round(w * (ctx.format === "story" ? 0.082 : 0.088)),
      color: ctx.colors.text,
      highlightColor: ctx.colors.accent,
      align: ctx.align,
      minFontSize: 18,
      lineHeight: 1.04,
    });
    if (node) nodes.push(node);
  }

  const taglineY = headlineY + headlineH + taglineGap;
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

  const servicesY = taglineY + taglineH + gap;
  const serviceAllocation = has.services
    ? phase3AllocateServices(ctx, {
        count: services.length,
        preferredY: servicesY,
        footerTop,
        gap,
        panel: true,
      })
    : null;
  if (has.services && services.length && serviceAllocation) {
    const node = phase3ServicesNode(ctx, {
      items: services,
      x: margin,
      y: serviceAllocation.y,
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
