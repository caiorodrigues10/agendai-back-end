/**
 * Família Fase 2 — "Tipográfico mínimo".
 *
 * Tipografia, espaço negativo e uma linha de acento. A foto é opcional e
 * só aparece quando o dono a forneceu (e o tratamento permite imagem); sem
 * foto, a família continua sendo uma arte tipográfica, sem placeholder.
 *
 * O texto usa as cores já resolvidas pelo contexto (o resolve garante o
 * contraste do texto com o fundo). CTA, lista, validade, contatos e QR só
 * entram quando o dado correspondente existe.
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
import { photoLayers, vectorLayer } from "../kit";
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

export function buildTipograficoMinimo(args: LayoutArgs): LayoutResult {
  const { ctx, data, photo, treatment } = args;
  const { w, h } = ctx.canvas;
  const has = phase2Presence(args);
  const services = phase2Services(data);

  const margin = Math.round(w * (ctx.format === "story" ? 0.07 : 0.075));
  const contentX = margin;
  const contentW = w - margin * 2;
  const contentRight = contentX + contentW;
  const footerBottom = h - margin;
  const gap = Math.round(h * (ctx.format === "story" ? 0.014 : 0.018));
  const smallGap = Math.max(8, Math.round(gap * 0.62));

  // ── Foto opcional: somente quando o dono a forneceu ───────────────────────
  const showPhoto = Boolean(photo) && treatment !== "none";
  const photoW = showPhoto ? Math.round(w * (ctx.format === "story" ? 0.20 : 0.22)) : 0;
  const photoH = showPhoto
    ? Math.round(h * (ctx.format === "square" ? 0.15 : ctx.format === "portrait" ? 0.13 : 0.105))
    : 0;
  const photoRect: Rect = {
    x: contentRight - photoW,
    y: margin,
    w: photoW,
    h: photoH,
  };
  const headerContentW = showPhoto ? contentW - photoW - gap : contentW;

  const logoSize = Math.round(Math.min(w * 0.09, h * 0.09));
  const promoW = has.promo ? Math.min(250, Math.round(headerContentW * 0.38)) : 0;
  const promoH = 56;
  const nameX = contentX + (has.logo ? logoSize + 14 : 0);
  const promoX = contentX + headerContentW - promoW;
  const nameW = Math.max(0, contentX + headerContentW - nameX - (has.promo ? promoW + 18 : 0));
  const headerH = Math.max(
    has.logo ? logoSize : 0,
    has.promo ? promoH : 0,
    has.businessName ? 42 : 0,
    showPhoto ? photoH : 0
  );
  const headerPart = headerH + (headerH ? gap : 0);

  const contactsH = 34;
  const ctaH = 64;
  const validFont = 24;
  const validH = phase2ValidityHeight(validFont, ctx.textScale, "text");
  const taglineH = ctx.format === "story" ? 66 : 58;
  const qrSize = has.qr ? Math.round(Math.min(w * 0.14, h * 0.09)) : 0;
  const qrPart = has.qr ? qrSize + smallGap : 0;
  const desiredHeadlineH = Math.round(
    h * (ctx.format === "square" ? 0.24 : ctx.format === "portrait" ? 0.22 : 0.18)
  );

  const minHeadlineH = 72;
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

  // A headline ocupa uma faixa mínima; o restante da altura fica com a
  // pilha inferior. A lista de serviços é a primeira a compactar.
  const headlineTop = margin + headerPart;
  const stackBottom = footerBottom - qrPart;
  // O QR fica no rodapé; mesmo sem outros blocos, a headline deve parar
  // acima dele para não sobrepor a matriz.
  const stackLimit = headlineTop + (has.headline ? minHeadlineH + gap : 0);
  const stack = phase2FitStack(stackBottom, Math.max(0, stackBottom - stackLimit), stackSpecs);
  const anchors = stack.anchors;
  const stackTop = stack.stackTop;
  const serviceMetrics = phase2ServiceMetrics(ctx, services.length, stack.serviceRow);

  const headlineH = has.headline
    ? Math.max(
        minHeadlineH,
        Math.min(
          desiredHeadlineH,
          stack.blocks.length ? stackTop - gap - headlineTop : footerBottom - headlineTop
        )
      )
    : 0;
  const headlineBoxH = has.headline
    ? Math.max(minHeadlineH, Math.min(headlineH, stackTop - gap - headlineTop))
    : 0;

  const hasContent =
    has.logo ||
    has.businessName ||
    has.headline ||
    has.tagline ||
    has.cta ||
    has.contacts ||
    has.services ||
    has.validUntil ||
    has.promo ||
    has.qr ||
    showPhoto;
  const nodes: unknown[] = [];
  const layers: Layer[] = [
    vectorLayer(
      w,
      h,
      [
        shape(ctx, {
          id: "minimal-bg",
          x: 0,
          y: 0,
          w,
          h,
          background: ctx.colors.bg,
        }),
      ]
    ),
  ];

  // ── Fundo tipográfico ─────────────────────────────────────────────────────
  nodes.push(
    shape(ctx, {
      id: "minimal-rule",
      x: contentX,
      y: margin - Math.round(h * 0.018),
      w: Math.round(contentW * 0.22),
      h: Math.max(4, Math.round(h * 0.004)),
      background: ctx.colors.accent,
      radius: 999,
    }),
    shape(ctx, {
      id: "minimal-square",
      x: contentRight - Math.round(w * 0.055),
      y: footerBottom - Math.round(w * 0.055),
      w: Math.round(w * 0.055),
      h: Math.round(w * 0.055),
      background: ctx.colors.accent,
      radius: 8,
      rotate: 8,
    })
  );

  // ── Foto opcional no canto superior direito ───────────────────────────────
  // A foto fica entre o fundo e o conteúdo para nunca ser coberta pela arte.
  if (showPhoto && photo) {
    layers.push(...photoLayers(ctx, photo, treatment, 0, photoRect, { direction: "none" }));
    nodes.push(
      shape(ctx, {
        id: "minimal-photo-frame",
        x: photoRect.x - 8,
        y: photoRect.y - 8,
        w: photoRect.w + 16,
        h: photoRect.h + 16,
        background: "transparent",
        radius: 18,
        border: `2px solid ${ctx.colors.accent}`,
      })
    );
  }

  // ── Cabeçalho ─────────────────────────────────────────────────────────────
  if (has.logo) {
    nodes.push(
      logo(ctx, {
        id: "logo",
        src: data.logoUrl,
        name: data.businessName,
        x: contentX,
        y: margin,
        size: logoSize,
        shape: data.logoShape,
        plate: true,
        plateColor: "rgba(255, 255, 255, 0.94)",
        monogramBg: ctx.colors.accent,
        monogramColor: ctx.colors.accentInk,
      })!
    );
  }

  if (has.businessName && nameW > 80) {
    nodes.push(
      text(ctx, {
        id: "businessName",
        value: data.businessName,
        x: nameX,
        y: margin + Math.max(0, Math.round((logoSize - 34) / 2)),
        w: nameW,
        h: 42,
        fontSize: 26,
        role: "heading",
        fontWeight: 700,
        color: ctx.colors.text,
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
        label: phase2PromoText(data.promo, promoW, 22, ctx.textScale),
        x: promoX,
        y: margin,
        w: promoW,
        h: promoH,
        fontSize: 22,
        background: ctx.colors.accent,
        color: ctx.colors.accentInk,
        shape: "pill",
      })!
    );
  }

  // ── Headline ──────────────────────────────────────────────────────────────
  if (has.headline) {
    nodes.push(
      phase2Headline(ctx, {
        id: "headline",
        value: data.headline,
        highlight: has.highlight ? data.highlight : undefined,
        x: contentX,
        y: headlineTop,
        w: headerContentW,
        h: headlineBoxH,
        fontSize: Math.round(w * (stack.blocks.length <= 1 ? 0.125 : 0.112)),
        color: ctx.colors.text,
        highlightColor: ctx.colors.accent,
        align: ctx.align,
        minFontSize: 34,
        lineHeight: 1.02,
      })
    );
  }

  // ── Serviços ──────────────────────────────────────────────────────────────
  if (has.services) {
    nodes.push(
      servicesList(ctx, {
        id: "services",
        items: services,
        x: contentX,
        y: anchors.services ?? stackBottom,
        w: contentW,
        rowHeight: serviceMetrics.rowHeight,
        fontSize: serviceMetrics.fontSize,
        panel: false,
        color: ctx.colors.text,
        priceColor: ctx.colors.accent,
        accentColor: ctx.colors.accent,
        divider: true,
        align: ctx.align,
      })!
    );
  }

  if (has.validUntil) {
    nodes.push(
      validUntil(ctx, {
        id: "validUntil",
        value: phase2Validity(data.validUntil, contentW, validFont, ctx.textScale),
        x: contentX,
        y: anchors.validUntil ?? stackBottom,
        fontSize: validFont,
        color: ctx.colors.text,
        shape: "text",
      })!
    );
  }

  if (has.cta) {
    const buttonW = Math.min(contentW, 570);
    const buttonX = ctx.align === "center" ? contentX + Math.round((contentW - buttonW) / 2) : contentX;
    nodes.push(
      cta(ctx, {
        id: "cta",
        label: phase2OneLine(
          data.cta,
          phase2MaxChars(buttonW, 29, ctx.textScale, 0.62, 64)
        ),
        x: buttonX,
        y: anchors.cta ?? stackBottom,
        w: buttonW,
        h: stack.heights.cta ?? ctaH,
        background: "transparent",
        color: ctx.colors.text,
        fontSize: 29,
        radius: 999,
        role: "heading",
        border: `2px solid ${ctx.colors.accent}`,
      })!
    );
  }

  if (has.tagline) {
    nodes.push(
      text(ctx, {
        id: "tagline",
        value: data.tagline,
        x: contentX,
        y: anchors.tagline ?? stackBottom,
        w: contentW,
        h: stack.heights.tagline ?? taglineH,
        fontSize: 28,
        color: ctx.colors.muted,
        role: "body",
        align: ctx.align,
        fit: true,
        minFontSize: 20,
        lineHeight: 1.22,
      })!
    );
  }

  if (has.contacts) {
    const contactW = contentW - (has.qr ? qrSize + 16 : 0);
    const contactFont = 24;
    nodes.push(
      contact(ctx, {
        id: "contacts",
        parts: phase2ContactParts(
          [data.whatsapp, data.instagram, data.address],
          phase2MaxChars(contactW, contactFont, ctx.textScale, 0.55)
        ),
        x: contentX,
        y: anchors.contacts ?? stackBottom,
        w: contactW,
        fontSize: contactFont,
        color: ctx.colors.muted,
        align: ctx.align,
      })!
    );
  }

  if (has.qr) {
    nodes.push(
      qr(ctx, {
        id: "qr",
        value: data.qr,
        x: contentRight - qrSize,
        y: footerBottom - qrSize,
        size: qrSize,
        radius: 8,
      })!
    );
  }

  layers.push(vectorLayer(w, h, nodes));

  // ── Zona de texto ─────────────────────────────────────────────────────────
  const zoneTop = has.headline ? headlineTop : margin + headerPart;
  const textZone: Rect = hasContent
    ? {
        x: contentX,
        y: Math.max(margin, zoneTop),
        w: contentW,
        h: Math.max(80, footerBottom - Math.max(margin, zoneTop)),
      }
    : { x: margin, y: margin, w: contentW, h: Math.round(h * 0.2) };

  return {
    layers,
    textZone,
    ...(showPhoto ? { photoRect } : {}),
  };
}
