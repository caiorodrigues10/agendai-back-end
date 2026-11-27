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
} from "./_common";

/**
 * Família "Grade modular": assimetria em células, faixa de marca no topo,
 * chamada à esquerda e serviços numa faixa inferior. A foto do dono, quando
 * existe, ocupa a célula diagonal; sem foto, a célula vira geometria.
 */
export function buildGradeModular(args: LayoutArgs): LayoutResult {
  const { ctx, data, photo, treatment, scrim } = args;
  const { w, h } = ctx.canvas;
  const g = geoFor(ctx.format, w, h, ctx.density, { gapFactor: 0.027 });
  const gap = Math.round(g.gap * ctx.style.spacing);
  const has = phase3Presence(args);
  const services = phase3Services(data);
  const layers: Layer[] = [...phase3BackgroundLayers(ctx)];
  const nodes: unknown[] = [...phase3FrameNodes(ctx, { defaultFrame: "corners" })];

  const margin = g.margin;
  const contentW = g.contentW;
  const contentBottom = h - margin;
  const qrSize = has.qr ? Math.round(w * (ctx.format === "story" ? 0.12 : 0.105)) : 0;
  const logoSize = Math.round(w * (ctx.format === "story" ? 0.085 : 0.078));
  const nameH = Math.round(h * 0.032);
  const headerH = Math.max(has.qr ? qrSize : 0, has.logo ? logoSize : 0, has.businessName ? nameH : 0);
  const headerY = margin;
  const headerRight = margin + contentW;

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
    const nameX = has.logo ? margin + logoSize + Math.round(gap * 0.45) : margin;
    const reserved = (has.logo ? logoSize + Math.round(gap * 0.45) : 0) + (has.qr ? qrSize + gap : 0);
    const node = text(ctx, {
      id: "businessName",
      value: data.businessName,
      x: nameX,
      y: headerY + Math.round(Math.max(0, logoSize - nameH) / 2),
      w: Math.max(80, contentW - reserved),
      h: nameH,
      fontSize: Math.round(w * 0.024),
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
      x: headerRight - qrSize,
      y: headerY,
      size: qrSize,
      radius: Math.round(ctx.style.radius * 0.7),
    });
    if (node) nodes.push(node);
  }

  const bodyTop = headerY + headerH + gap;

  const contactH = Math.round(h * 0.045);
  const ctaH = Math.round(h * (ctx.format === "story" ? 0.062 : 0.068));
  const validH = Math.round(h * 0.045);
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
    h * (ctx.format === "story" ? 0.225 : ctx.format === "portrait" ? 0.235 : 0.25),
  );
  const preferredServicesY = bodyTop + baseUpperH + gap;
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
  const leftW = Math.round(contentW * 0.58);
  const rightX = margin + leftW + gap;
  const rightW = contentW - leftW - gap;
  const hasPhoto = Boolean(photo) && treatment !== "none";
  const headlineH = hasPhoto
    ? Math.round(upperH * 0.64)
    : Math.round(upperH * (has.tagline || has.promo ? 0.57 : 0.9));
  const taglineH = Math.round(upperH * 0.24);

  let photoRect: Rect | undefined;
  if (hasPhoto && photo) {
    const photoH = Math.round(upperH * 0.58);
    photoRect = { x: rightX, y: bodyTop, w: rightW, h: photoH };
    layers.push(...photoLayers(ctx, photo, treatment, scrim, photoRect, { direction: "none", edgeFade: true }));
  }

  if (has.headline) {
    const node = phase3Headline(ctx, {
      id: "headline",
      value: data.headline,
      highlight: data.highlight,
      x: margin,
      y: bodyTop,
      w: hasPhoto ? leftW : leftW,
      h: headlineH,
      fontSize: Math.round(w * (ctx.format === "story" ? 0.088 : 0.092)),
      color: ctx.colors.text,
      highlightColor: ctx.colors.accent,
      align: ctx.align,
      minFontSize: 18,
      lineHeight: 1.04,
    });
    if (node) nodes.push(node);
  }

  let promoY = bodyTop;
  let promoH = 0;
  if (has.promo) {
    promoH = Math.round(h * (ctx.format === "story" ? 0.055 : 0.065));
    const promoX = hasPhoto ? rightX : rightX;
    const promoYValue = hasPhoto && photoRect ? photoRect.y + photoRect.h + gap : bodyTop;
    promoY = promoYValue;
    const node = phase3PromoNode(ctx, data, {
      x: promoX,
      y: promoY,
      w: rightW,
      h: promoH,
      fontSize: Math.round(Math.min(28, promoH * 0.34)),
    });
    if (node) nodes.push(node);
  }

  if (has.tagline) {
    const taglineY = hasPhoto
      ? bodyTop + headlineH + gap
      : has.promo
        ? promoY + promoH + gap
        : bodyTop;
    const node = text(ctx, {
      id: "tagline",
      value: data.tagline,
      x: hasPhoto ? margin : rightX,
      y: taglineY,
      w: hasPhoto ? leftW : rightW,
      h: taglineH,
      fontSize: Math.round(w * 0.023),
      role: "body",
      color: ctx.colors.muted,
      align: ctx.align,
      fit: true,
      minFontSize: 12,
      lineHeight: 1.25,
    });
    if (node) nodes.push(node);
  }

  const servicesY = serviceAllocation?.y ?? bodyTop + upperH + gap;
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
    // A borda da célula deixa explícita a grade mesmo quando a paleta usa
    // panel == bg; não é uma camada de conteúdo e não colide no gate.
    nodes.push(
      {
        type: "div",
        props: {
          style: {
            position: "absolute",
            left: margin,
            top: servicesY,
            width: contentW,
            height: serviceAllocation.metrics.blockHeight,
            border: `${Math.max(2, Math.round(w * 0.0025))} solid ${ctx.colors.accent}`,
            borderRadius: ctx.style.radius,
            opacity: 0.36,
            boxSizing: "border-box",
          },
        },
      },
    );
  }

  if (has.contacts) {
    const node = phase3ContactsNode(ctx, data, {
      x: margin,
      y: anchors.contacts ?? contentBottom,
      w: contentW,
      fontSize: Math.round(w * 0.021),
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
      fontSize: Math.round(w * 0.023) / Math.max(0.1, ctx.textScale),
      radius: Math.min(ctx.style.radius, Math.round(ctaH * 0.28)),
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
      fontSize: Math.round(w * 0.02) / Math.max(0.1, ctx.textScale),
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
      y: bodyTop,
      w: contentW,
      h: Math.max(80, Math.min(h - bodyTop, upperH)),
    },
    ...(photoRect ? { photoRect } : {}),
  };
}
