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
import { geoFor, motifNodes, photoLayers, present, vectorLayer } from "../kit";
import {
  phase2NamedOnlyServiceMetrics,
  phase2SparseServiceMetrics,
  phase2SparseStoryServiceMetrics,
} from "./_common";
import type { LayoutArgs, LayoutResult } from "../types";

/**
 * Família "Neon vidro": cartões translúcidos sobre foto escura. CTA e contatos
 * ficam em compartimentos separados no rodapé; mesmo presentes simultaneamente,
 * as duas caixas nunca se sobrepõem.
 */
export function buildNeonVidro(args: LayoutArgs): LayoutResult {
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
  const denseOwnerContent =
    services.length > 0 &&
    services.every((item) => item.price === null || item.price === undefined) &&
    !hasPromo &&
    !has.validUntil;

  const photoRect: Rect = { x: 0, y: 0, w, h };
  if (photo && treatment !== "none") {
    layers.push(...photoLayers(ctx, photo, treatment, scrim, photoRect, { direction: "down" }));
  }
  nodes.push(...motifNodes(ctx, motif, w, h));

  // ── Cabeçalho ────────────────────────────────────────────────────────────
  const qrSize = has.qr ? Math.round(w * (denseOwnerContent ? 0.14 : 0.13)) : 0;
  const logoSize = Math.round(w * 0.085);
  const nameH = Math.round(h * 0.035);
  const headerH = Math.max(has.qr ? qrSize : 0, has.logo ? logoSize : 0, has.businessName ? nameH : 0);
  const headerY = g.margin;
  const headerRight = g.margin + g.contentW;

  if (has.logo) {
    const logoNode = logo(ctx, {
      id: "logo",
      src: data.logoUrl,
      name: data.businessName,
      x: g.margin,
      y: headerY,
      size: logoSize,
      shape: data.logoShape,
      plateColor: withAlpha(ctx.colors.panel, 0.92),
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

  // ── Corpo em colunas ─────────────────────────────────────────────────────
  const mainTop = headerY + headerH + g.gap;
  const columnGap = Math.round(g.gap * 0.8);
  // Em story, uma lista com 1–4 serviços ocupa a largura inteira abaixo do
  // conteúdo textual. A coluna estreita do formato quadrado/vertical deixa
  // uma faixa vertical vazia mesmo quando os serviços presentes são poucos.
  const sparseStory =
    ctx.format === "story" && has.services && services.length >= 1 && services.length <= 4;
  const leftW = has.services && !sparseStory ? Math.round(g.contentW * 0.58) : g.contentW;
  const rightX = g.margin + leftW + columnGap;
  const rightW = g.contentW - leftW - columnGap;

  const rowH = Math.round(h * (ctx.format === "story" ? 0.075 : 0.075));
  const validH = Math.round(h * (ctx.format === "story" ? 0.045 : 0.045));
  const bottom = h - g.margin;
  const rowY = bottom - rowH;
  const validY = has.validUntil ? rowY - g.gap - validH : undefined;
  const bodyLimit = (validY ?? rowY) - Math.round(g.gap * 0.7);

  const headlineH = has.headline
    ? Math.min(
        Math.round(h * 0.17),
        Math.max(72, bodyLimit - mainTop - (has.tagline ? Math.round(h * 0.06) : 0) - (hasPromo ? Math.round(h * 0.055) : 0))
      )
    : 0;
  const taglineH = has.tagline ? Math.round(h * 0.06) : 0;
  const promoH = hasPromo ? Math.round(h * 0.055) : 0;
  let cursor = mainTop;

  if (has.headline) {
    const headlineNode = headline(ctx, {
      id: "headline",
      value: data.headline,
      highlight: data.highlight,
      x: g.margin,
      y: cursor,
      w: leftW,
      h: headlineH,
      fontSize: Math.round(w * (denseOwnerContent ? 0.108 : 0.1)),
      color: ctx.colors.text,
      highlightColor: ctx.colors.accent,
      align: ctx.align,
      fit: true,
      minFontSize: 16,
      lineHeight: 1.03,
    });
    if (headlineNode) nodes.push(headlineNode);
    cursor += headlineH + Math.round(g.gap * 0.55);
  }
  if (has.tagline) {
    const taglineNode = text(ctx, {
      id: "tagline",
      value: data.tagline,
      x: g.margin,
      y: cursor,
      w: leftW,
      h: taglineH,
      fontSize: Math.round(w * 0.024),
      role: "body",
      color: ctx.colors.muted,
      align: ctx.align,
      fit: true,
      minFontSize: 12,
      lineHeight: 1.25,
    });
    if (taglineNode) nodes.push(taglineNode);
    cursor += taglineH + Math.round(g.gap * 0.55);
  }
  if (hasPromo) {
    nodes.push(
      shape(ctx, {
        id: "promo-surface",
        x: g.margin,
        y: cursor,
        w: leftW,
        h: promoH,
        background: withAlpha(ctx.colors.accent, 0.82),
        radius: promoH,
        border: `2px solid ${ctx.colors.accent}`,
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
    if (sparseStory) cursor += promoH + Math.round(g.gap * 0.55);
  }

  if (has.services) {
    let serviceRowH = Math.max(32, Math.round(w * 0.03));
    let serviceFontSize = Math.max(12, serviceRowH / (ctx.textScale * 1.55));
    let servicesX = rightX;
    let servicesY = mainTop;
    let servicesW = rightW;

    if (sparseStory) {
      const availableHeight = Math.max(0, bodyLimit - cursor);
      const maxRowHeight =
        services.length === 1 ? 360 : services.length === 2 ? 300 : services.length === 3 ? 220 : 180;
      const metrics = phase2SparseStoryServiceMetrics(ctx, services.length, availableHeight, {
        minRowHeight: 84,
        maxRowHeight,
      });
      serviceRowH = metrics.rowHeight;
      serviceFontSize = metrics.fontSize;
      servicesX = g.margin;
      servicesY = cursor;
      servicesW = g.contentW;
    } else {
      const namedOnlyMetrics = phase2NamedOnlyServiceMetrics(
        ctx,
        services,
        bodyLimit - mainTop,
        {
          minRowHeight: services.length > 4 ? 30 : 44,
          maxRowHeight:
            ctx.format === "portrait"
              ? services.length > 4
                ? 54
                : [180, 140, 120, 100][services.length - 1]!
              : services.length > 4
                ? 44
                : [200, 110, 80, 68][services.length - 1]!,
          maxFontSize: 34,
          hasPromo,
          hasValidUntil: has.validUntil,
        },
      );
      if (namedOnlyMetrics) {
        serviceRowH = namedOnlyMetrics.rowHeight;
        serviceFontSize = namedOnlyMetrics.fontSize;
        // Sem preço, a lista real deve fechar a faixa vertical disponível;
        // deixá-la alinhada ao topo criava uma faixa oca antes do rodapé.
        servicesY = Math.max(mainTop, bodyLimit - namedOnlyMetrics.blockHeight);
      } else if (services.length >= 1 && services.length <= 4) {
        const maxRowHeights =
          ctx.format === "portrait" ? [180, 100, 80, 80] : [200, 110, 80, 68];
        const metrics = phase2SparseServiceMetrics(
          ctx,
          services.length,
          bodyLimit - mainTop,
          { minRowHeight: 44, maxRowHeight: maxRowHeights[services.length - 1]! },
        );
        serviceRowH = metrics.rowHeight;
        serviceFontSize = metrics.fontSize;
      }
    }

    const servicesNode = servicesList(ctx, {
      id: "services",
      items: services,
      x: servicesX,
      y: servicesY,
      w: servicesW,
      rowHeight: serviceRowH,
      fontSize: serviceFontSize,
      panel: true,
      background: withAlpha(ctx.colors.panel, 0.58),
      color: ctx.colors.text,
      priceColor: ctx.colors.accent,
      accentColor: ctx.colors.accent,
      radius: Math.round(w * 0.024),
      align: ctx.align,
      divider: true,
    });
    if (servicesNode) nodes.push(servicesNode);
  }

  // ── Validade ─────────────────────────────────────────────────────────────
  if (has.validUntil && validY !== undefined) {
    const validNode = validUntil(ctx, {
      id: "validUntil",
      value: data.validUntil,
      x: g.margin,
      y: validY,
      w: g.contentW,
      fontSize: Math.round(w * 0.021) / Math.max(0.1, ctx.textScale),
      color: ctx.colors.text,
      background: withAlpha(ctx.colors.panel, 0.62),
      shape: "pill",
    });
    if (validNode) nodes.push(validNode);
  }

  // ── Rodapé: CTA e contatos em caixas distintas ───────────────────────────
  const both = has.cta && has.contacts;
  const ctaW = both ? Math.round(g.contentW * 0.44) : g.contentW;
  const contactsX = both ? g.margin + ctaW + columnGap : g.margin;
  const contactsW = both ? g.contentW - ctaW - columnGap : g.contentW;

  if (has.cta) {
    const ctaNode = cta(ctx, {
      id: "cta",
      label: data.cta,
      x: g.margin,
      y: rowY,
      w: ctaW,
      h: rowH,
      background: ctx.colors.accent,
      color: ctx.colors.accentInk,
      fontSize: Math.round(w * 0.024) / Math.max(0.1, ctx.textScale),
      radius: Math.round(rowH * 0.22),
    });
    if (ctaNode) nodes.push(ctaNode);
  }

  if (has.contacts) {
    const glass = shape(ctx, {
      id: "contacts-surface",
      x: contactsX,
      y: rowY,
      w: contactsW,
      h: rowH,
      background: withAlpha(ctx.colors.panel, 0.52),
      radius: Math.round(rowH * 0.2),
      border: `1px solid ${withAlpha(ctx.colors.accent, 0.55)}`,
    });
    if (glass) nodes.push(glass);
    const parts = [data.whatsapp, data.instagram, data.address].filter(
      (part): part is string => Boolean(part?.trim())
    );
    const contactsNode = contact(ctx, {
      id: "contacts",
      parts: [fitSingleLine(parts.join("  ·  "), contactsW - 28, 14, 0.55)],
      x: contactsX + 14,
      y: rowY + Math.round(rowH * 0.5) - Math.round(w * 0.011),
      w: contactsW - 28,
      fontSize: Math.round(w * 0.022),
      color: ctx.colors.text,
      align: ctx.align,
    });
    if (contactsNode) nodes.push(contactsNode);
  }

  layers.push(vectorLayer(w, h, nodes));

  const textZone: Rect = {
    x: g.margin,
    y: mainTop,
    w: g.contentW,
    h: Math.max(80, Math.min(Math.max(0, bodyLimit - mainTop), h - mainTop)),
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
