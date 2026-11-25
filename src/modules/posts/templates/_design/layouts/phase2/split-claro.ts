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
import type { LayoutArgs, LayoutResult } from "../types";

/**
 * Família "Split claro": a foto ocupa uma metade e o conteúdo fica num painel
 * claro na outra. Em story o corte é horizontal; nos demais formatos é
 * vertical. O painel inferior é montado de baixo para cima e só recebe
 * blocos que realmente existem.
 */
export function buildSplitClaro(args: LayoutArgs): LayoutResult {
  const { ctx, data, photo, treatment, scrim, motif } = args;
  const { w, h } = ctx.canvas;
  const g = geoFor(ctx.format, w, h, ctx.density);
  const layers: Layer[] = [];
  const nodes: unknown[] = [];

  const vertical = ctx.format !== "story";
  const splitRatio = ctx.format === "square" ? 0.46 : 0.44;
  const splitX = vertical ? Math.round(w * splitRatio) : 0;
  const splitY = vertical ? 0 : Math.round(h * 0.28);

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

  // ── Foto na metade da arte ────────────────────────────────────────────────
  const photoRegion: Rect = vertical
    ? { x: 0, y: 0, w: splitX, h }
    : { x: 0, y: 0, w, h: splitY };
  let photoRect = photoRegion;
  if (treatment === "circle") {
    const diameter = Math.round(Math.min(photoRegion.w * 0.82, photoRegion.h * 0.82));
    photoRect = {
      x: photoRegion.x + Math.round((photoRegion.w - diameter) / 2),
      y: photoRegion.y + Math.round((photoRegion.h - diameter) / 2),
      w: diameter,
      h: diameter,
    };
  }
  if (photo && treatment !== "none") {
    layers.push(...photoLayers(ctx, photo, treatment, scrim, photoRect, { direction: "none" }));
  }

  nodes.push(...motifNodes(ctx, motif, w, h));

  // ── Painel claro e divisor ───────────────────────────────────────────────
  const panelX = vertical ? splitX : 0;
  const panelY = vertical ? 0 : splitY;
  const panelW = vertical ? w - splitX : w;
  const panelH = vertical ? h : h - splitY;
  nodes.push(
    shape(ctx, {
      id: "split-panel",
      x: panelX,
      y: panelY,
      w: panelW,
      h: panelH,
      background: ctx.colors.bg,
    })
  );
  nodes.push(
    shape(ctx, {
      id: "split-divider",
      x: vertical ? splitX - 3 : 0,
      y: vertical ? 0 : splitY - 3,
      w: vertical ? 6 : w,
      h: vertical ? h : 6,
      background: ctx.colors.accent,
      opacity: 0.8,
    })
  );

  const contentX = vertical ? splitX + g.margin : g.margin;
  const contentW = vertical ? w - splitX - g.margin * 2 : g.contentW;
  const contentBottom = h - g.margin;
  const qrSize = has.qr ? Math.round(w * 0.12) : 0;
  const logoSize = Math.round(w * 0.085);
  const nameH = Math.round(h * 0.035);
  const headerH = Math.max(has.qr ? qrSize : 0, has.logo ? logoSize : 0, has.businessName ? nameH : 0);
  const headerY = vertical ? g.margin : splitY + g.margin;

  // ── Marca + QR no cabeçalho ──────────────────────────────────────────────
  const headerRight = contentX + contentW;
  const headerLeftW = contentW - (has.qr ? qrSize + g.gap : 0);
  if (has.logo) {
    const logoNode = logo(ctx, {
      id: "logo",
      src: data.logoUrl,
      name: data.businessName,
      x: contentX,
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
    const nameX = has.logo ? contentX + logoSize + Math.round(g.gap * 0.45) : contentX;
    const nameW = Math.max(40, headerLeftW - (has.logo ? logoSize + Math.round(g.gap * 0.45) : 0));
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

  // ── Pilha inferior: apenas blocos presentes ──────────────────────────────
  const contactH = Math.round(h * (ctx.format === "story" ? 0.06 : 0.055));
  const ctaH = Math.round(h * (ctx.format === "story" ? 0.07 : 0.065));
  const validH = Math.round(h * (ctx.format === "story" ? 0.05 : 0.045));
  const taglineH = Math.round(h * (ctx.format === "story" ? 0.05 : 0.045));

  const blocks: AnchorBlock[] = [];
  if (has.contacts) blocks.push({ key: "contacts", h: contactH, gap: g.gap });
  if (has.cta) blocks.push({ key: "cta", h: ctaH, gap: g.gap });
  if (has.validUntil) blocks.push({ key: "validUntil", h: validH, gap: g.gap });
  if (has.tagline) blocks.push({ key: "tagline", h: taglineH, gap: g.gap });
  const anchors = anchorUp(contentBottom, blocks);
  const stackTop =
    anchors.tagline ?? anchors.validUntil ?? anchors.cta ?? anchors.contacts ?? contentBottom;

  // ── Corpo: headline + serviços, sem reservar espaço para blocos ausentes ─
  const bodyTop = headerY + headerH + g.gap;
  const bodyLimit = Math.max(bodyTop, stackTop - Math.round(g.gap * 0.65));
  const bodyAvailable = Math.max(0, bodyLimit - bodyTop);
  const serviceRowH = Math.max(32, Math.round(w * 0.03));
  const servicesH = has.services
    ? servicesListHeight(services.length, { rowHeight: serviceRowH, panel: true })
    : 0;
  const headlineH = has.headline
    ? Math.max(64, Math.min(Math.round(h * 0.16), bodyAvailable - servicesH - (has.services ? g.gap : 0)))
    : 0;
  const serviceY = bodyTop + (has.headline ? headlineH + g.gap : 0);

  if (has.headline) {
    const headlineNode = headline(ctx, {
      id: "headline",
      value: data.headline,
      highlight: data.highlight,
      x: contentX,
      y: bodyTop,
      w: contentW,
      h: headlineH,
      fontSize: Math.round(w * 0.095),
      color: ctx.colors.text,
      highlightColor: ctx.colors.accent,
      align: ctx.align,
      fit: true,
      minFontSize: 16,
      lineHeight: 1.05,
    });
    if (headlineNode) nodes.push(headlineNode);
  }

  if (has.services) {
    const servicesNode = servicesList(ctx, {
      id: "services",
      items: services,
      x: contentX,
      y: serviceY,
      w: contentW,
      rowHeight: serviceRowH,
      fontSize: Math.max(12, serviceRowH / (ctx.textScale * 1.55)),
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

  // ── Promoção opcional sobre a área da foto ───────────────────────────────
  if (hasPromo && data.promo) {
    const promoW = vertical ? Math.max(180, splitX - g.margin * 2) : Math.min(Math.round(w * 0.62), contentW);
    const promoH = Math.round(h * (vertical ? 0.075 : 0.055));
    const promoX = vertical ? g.margin : g.margin;
    const promoY = vertical ? h - g.margin - promoH : splitY - g.margin - promoH;
    nodes.push(
      shape(ctx, {
        id: "promo-surface",
        x: promoX,
        y: promoY,
        w: promoW,
        h: promoH,
        background: ctx.colors.accent,
        radius: promoH,
      })
    );
    const promoNode = text(ctx, {
      id: "promo",
      value: promoText,
      x: promoX + Math.round(promoH * 0.35),
      y: promoY + Math.round(promoH * 0.12),
      w: promoW - Math.round(promoH * 0.7),
      h: Math.round(promoH * 0.76),
      fontSize: Math.round(Math.min(promoH * 0.42, w * 0.03)),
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

  // ── Contato, CTA, validade e tagline ─────────────────────────────────────
  if (has.contacts) {
    const parts = [data.whatsapp, data.instagram, data.address].filter(
      (part): part is string => Boolean(part?.trim())
    );
    const contactsNode = contact(ctx, {
      id: "contacts",
      parts: [fitSingleLine(parts.join("  ·  "), contentW, 14, 0.55)],
      x: contentX,
      y: anchors.contacts ?? contentBottom,
      w: contentW,
      fontSize: Math.round(w * 0.022),
      color: ctx.colors.text,
      align: ctx.align,
    });
    if (contactsNode) nodes.push(contactsNode);
  }

  if (has.cta) {
    const ctaW = contentW;
    const ctaNode = cta(ctx, {
      id: "cta",
      label: data.cta,
      x: contentX,
      y: anchors.cta ?? contentBottom,
      w: ctaW,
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
      x: contentX,
      y: anchors.validUntil ?? contentBottom,
      w: contentW,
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
      x: contentX,
      y: anchors.tagline ?? contentBottom,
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
    if (taglineNode) nodes.push(taglineNode);
  }

  layers.push(vectorLayer(w, h, nodes));

  const textZone: Rect = {
    x: contentX,
    y: bodyTop,
    w: contentW,
    h: Math.max(80, Math.min(h - bodyTop, contentBottom - bodyTop)),
  };
  return { layers, textZone, photoRect };
}

/** Encurta uma linha para caber no menor tamanho permitido pela primitiva. */
function fitSingleLine(value: string, width: number, minFontSize: number, charFactor: number): string {
  const maxChars = Math.max(4, Math.floor(Math.max(0, width - 8) / (minFontSize * charFactor)));
  return value.length > maxChars ? `${value.slice(0, maxChars - 1).trimEnd()}…` : value;
}


