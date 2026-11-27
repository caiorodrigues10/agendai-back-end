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
 * Família "Ticket de serviços": painel estreito com borda perfurada, linhas
 * de serviço e selo promocional. É a única família do lote marcada como
 * promocional e, por isso, não é oferecida publicamente em `LAW_FIRM`.
 */
export function buildTicketServicos(args: LayoutArgs): LayoutResult {
  const { ctx, data, photo, treatment, scrim } = args;
  const { w, h } = ctx.canvas;
  const g = geoFor(ctx.format, w, h, ctx.density, { gapFactor: 0.024 });
  const gap = Math.round(g.gap * ctx.style.spacing);
  const has = phase3Presence(args);
  const services = phase3Services(data);
  const layers: Layer[] = [...phase3BackgroundLayers(ctx)];
  const nodes: unknown[] = [];

  const ticketX = Math.round(w * 0.065);
  const ticketW = w - ticketX * 2;
  const ticketY = Math.round(h * 0.025);
  const ticketH = h - ticketY * 2;
  const innerX = ticketX + Math.round(w * 0.055);
  const innerW = ticketW - Math.round(w * 0.11);
  const innerBottom = ticketY + ticketH - Math.round(h * 0.035);

  const contactH = Math.round(h * 0.043);
  const ctaH = Math.round(h * (ctx.format === "story" ? 0.06 : 0.066));
  const validH = Math.round(h * 0.043);
  const footerBlocks: AnchorBlock[] = [];
  if (has.contacts) footerBlocks.push({ key: "contacts", h: contactH, gap });
  if (has.cta) footerBlocks.push({ key: "cta", h: ctaH, gap });
  if (has.validUntil) footerBlocks.push({ key: "validUntil", h: validH, gap });
  const anchors = anchorUp(innerBottom, footerBlocks);
  const footerTop = Math.min(
    ...Object.values(anchors).filter((value): value is number => typeof value === "number"),
    innerBottom,
  );

  const ticketPanel = phase3Surface(ctx, "ticket-panel", {
    x: ticketX,
    y: ticketY,
    w: ticketW,
    h: ticketH,
  }, {
    background: ctx.colors.panel,
    radius: ctx.style.radius,
    border: `${Math.max(3, Math.round(w * 0.004))} solid ${ctx.colors.accent}`,
  });
  if (ticketPanel) nodes.push(ticketPanel);

  // Perfuração lateral: pontos do mesmo acento, sem imagem ou texto.
  const perforationCount = Math.max(6, Math.round(ticketH / 150));
  for (let index = 0; index < perforationCount; index += 1) {
    const y = ticketY + Math.round(((index + 0.5) * ticketH) / perforationCount);
    const size = Math.max(10, Math.round(w * 0.014));
    const left = phase3Surface(ctx, `ticket-notch-left-${index}`, {
      x: ticketX - Math.round(size / 2),
      y: y - Math.round(size / 2),
      w: size,
      h: size,
    }, { radius: 999, background: ctx.colors.bg });
    const right = phase3Surface(ctx, `ticket-notch-right-${index}`, {
      x: ticketX + ticketW - Math.round(size / 2),
      y: y - Math.round(size / 2),
      w: size,
      h: size,
    }, { radius: 999, background: ctx.colors.bg });
    if (left) nodes.push(left);
    if (right) nodes.push(right);
  }

  const qrSize = has.qr ? Math.round(w * (ctx.format === "story" ? 0.105 : 0.095)) : 0;
  const logoSize = Math.round(w * (ctx.format === "story" ? 0.078 : 0.072));
  const nameH = Math.round(h * 0.03);
  const headerH = Math.max(has.qr ? qrSize : 0, has.logo ? logoSize : 0, has.businessName ? nameH : 0);
  const headerY = ticketY + Math.round(h * 0.035);

  if (has.logo) {
    const node = logo(ctx, {
      id: "logo",
      src: data.logoUrl,
      name: data.businessName,
      x: innerX,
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
    const nameX = has.logo ? innerX + logoSize + Math.round(gap * 0.42) : innerX;
    const reserved = (has.logo ? logoSize + Math.round(gap * 0.42) : 0) + (has.qr ? qrSize + gap : 0);
    const node = text(ctx, {
      id: "businessName",
      value: data.businessName,
      x: nameX,
      y: headerY + Math.round(Math.max(0, logoSize - nameH) / 2),
      w: Math.max(80, innerW - reserved),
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
      x: innerX + innerW - qrSize,
      y: headerY,
      size: qrSize,
      radius: Math.round(ctx.style.radius * 0.6),
    });
    if (node) nodes.push(node);
  }

  let cursor = headerY + headerH + gap;
  let headlineH = Math.round(
    h * (ctx.format === "story" ? 0.16 : ctx.format === "portrait" ? 0.15 : 0.17),
  );
  let taglineH = Math.round(h * (ctx.format === "story" ? 0.055 : 0.06));
  const promoH = Math.round(h * (ctx.format === "story" ? 0.052 : 0.065));
  if (has.promo) {
    const node = phase3PromoNode(ctx, data, {
      x: innerX,
      y: cursor,
      w: innerW,
      h: promoH,
      fontSize: Math.round(Math.min(29, promoH * 0.34)),
    });
    if (node) nodes.push(node);
    cursor += promoH + gap;
  }

  const preferredServicesY = cursor + headlineH + gap + taglineH + gap;
  const serviceAllocation = has.services
    ? phase3AllocateServices(ctx, {
        count: services.length,
        preferredY: preferredServicesY,
        footerTop,
        gap,
        panel: false,
      })
    : null;
  if (serviceAllocation) {
    const headlineReduction = Math.min(
      serviceAllocation.reduction,
      Math.max(0, headlineH - 72),
    );
    headlineH -= headlineReduction;
    const remainingReduction = serviceAllocation.reduction - headlineReduction;
    taglineH = Math.max(36, taglineH - remainingReduction);
  }

  const hasPhoto = Boolean(photo) && treatment !== "none";
  const headlineW = hasPhoto ? Math.round(innerW * 0.64) : innerW;
  let photoRect: Rect | undefined;
  if (hasPhoto && photo) {
    const photoW = innerW - headlineW - gap;
    photoRect = { x: innerX + headlineW + gap, y: cursor, w: photoW, h: headlineH };
    layers.push(...photoLayers(ctx, photo, treatment, scrim, photoRect, { direction: "none", edgeFade: true }));
  }
  if (has.headline) {
    const node = phase3Headline(ctx, {
      id: "headline",
      value: data.headline,
      highlight: data.highlight,
      x: innerX,
      y: cursor,
      w: headlineW,
      h: headlineH,
      fontSize: Math.round(w * (ctx.format === "story" ? 0.082 : 0.086)),
      color: ctx.colors.text,
      highlightColor: ctx.colors.accent,
      align: ctx.align,
      minFontSize: 18,
      lineHeight: 1.05,
    });
    if (node) nodes.push(node);
  }
  cursor += headlineH + gap;

  if (has.tagline) {
    const node = text(ctx, {
      id: "tagline",
      value: data.tagline,
      x: innerX,
      y: cursor,
      w: innerW,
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
    cursor += taglineH + gap;
  }

  const servicesY = cursor;
  const servicesAvailable = Math.max(0, footerTop - servicesY - gap);
  if (has.services && services.length) {
    const node = phase3ServicesNode(ctx, {
      items: services,
      x: innerX,
      y: servicesY,
      w: innerW,
      availableHeight: servicesAvailable,
      panel: false,
      divider: true,
    });
    if (node) nodes.push(node);
    const divider = phase3Surface(ctx, "ticket-divider", {
      x: innerX,
      y: servicesY,
      w: innerW,
      h: Math.max(2, Math.round(w * 0.003)),
    }, { radius: 999, background: ctx.colors.accent, opacity: 0.7 });
    if (divider) nodes.push(divider);
  }

  if (has.contacts) {
    const node = phase3ContactsNode(ctx, data, {
      x: innerX,
      y: anchors.contacts ?? innerBottom,
      w: innerW,
      fontSize: Math.round(w * 0.02),
    });
    if (node) nodes.push(node);
  }
  if (has.cta) {
    const node = cta(ctx, {
      id: "cta",
      label: data.cta,
      x: innerX,
      y: anchors.cta ?? innerBottom,
      w: innerW,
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
      x: innerX,
      y: anchors.validUntil ?? innerBottom,
      w: innerW,
      fontSize: Math.round(w * 0.019) / Math.max(0.1, ctx.textScale),
      color: ctx.colors.text,
      background: ctx.colors.bg,
      shape: "pill",
    });
    if (node) nodes.push(node);
  }

  nodes.push(...phase3FrameNodes(ctx, { defaultFrame: "line" }));
  layers.push(vectorLayer(w, h, nodes));
  return {
    layers,
    textZone: {
      x: innerX,
      y: headerY,
      w: innerW,
      h: Math.max(80, Math.min(innerBottom - headerY, headerH + headlineH + gap)),
    },
    ...(photoRect ? { photoRect } : {}),
  };
}
