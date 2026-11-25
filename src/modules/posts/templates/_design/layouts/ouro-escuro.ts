/**
 * Layout #2 — "Dourado escuro" (família 1 da Fase 2).
 *
 * Fundo escuro + dourado: moldura fina de acento, logo no topo-esquerdo,
 * selo de promoção no topo-direito, chamada grande com a palavra de destaque
 * em dourado e linha de acento, e a pilha de baixo para cima
 * (QR → contatos → CTA → validade → legenda).
 *
 * Serve de **referência** para as demais famílias: frações por formato,
 * `present()` por bloco, recomposição com poucos dados (fonte maior quando
 * menos blocos existem) e `fit` em todo texto.
 */
import type { Layer, Rect } from "../../_engine/types";
import {
  contact,
  cta,
  headline,
  logo,
  promoBadge,
  qr,
  tagline,
  validUntil,
} from "../primitives";
import {
  anchorDown,
  anchorUp,
  geoFor,
  motifNodes,
  photoLayers,
  photoRectFor,
  present,
  textZoneFrom,
  vectorLayer,
  type AnchorBlock,
} from "./kit";
import type { LayoutArgs, LayoutResult } from "./types";

export function buildOuroEscuro(args: LayoutArgs): LayoutResult {
  const { ctx, data, photo, treatment, scrim, motif } = args;
  const { w, h } = ctx.canvas;
  const g = geoFor(ctx.format, w, h, ctx.density);
  const nodes: unknown[] = [];
  const layers: Layer[] = [];

  // ── Foto + scrim + motivo ────────────────────────────────────────────────
  const hasPhoto = Boolean(photo) && treatment !== "none";
  if (hasPhoto && photo) {
    layers.push(
      ...photoLayers(ctx, photo, treatment, scrim, photoRectFor(ctx.format, w, h, treatment), {
        direction: "down",
      })
    );
  }
  nodes.push(...motifNodes(ctx, motif, w, h));

  // ── Presença (só o que o dono preencheu) ────────────────────────────────
  const has = {
    logo: (present(ctx, "logo", data.businessName) || Boolean(data.logoUrl?.trim())),
    promo: Boolean(data.promo) && ctx.visible("promo"),
    headline: present(ctx, "headline", data.headline),
    tagline: present(ctx, "tagline", data.tagline),
    validUntil: present(ctx, "validUntil", data.validUntil),
    cta: present(ctx, "cta", data.cta),
    qr: present(ctx, "qr", data.qr),
    contacts:
      present(ctx, "contacts", data.whatsapp) ||
      present(ctx, "contacts", data.instagram) ||
      present(ctx, "contacts", data.address),
  };

  // ── Recomposição: menos blocos ⇒ chamada maior (regra 3) ─────────────────
  const stackCount = [has.contacts, has.cta, has.validUntil, has.tagline, has.qr].filter(Boolean).length;
  const headlineBoost = stackCount <= 1 ? 1.2 : stackCount === 2 ? 1.1 : 1;

  // ── Pilha de baixo para cima (cada bloco só reserva espaço se existe) ───
  const qrSize = has.qr ? Math.round(w * 0.17) : 0;
  const ctaW = Math.min(g.contentW, 640);
  const ctaH = 96;
  const taglineH = 78;
  const validH = 58;

  const blocks: AnchorBlock[] = [];
  if (has.qr) blocks.push({ key: "qr", h: qrSize, gap: Math.round(g.gap * 0.6) });
  if (has.contacts) blocks.push({ key: "contacts", h: 36, gap: g.gap });
  if (has.cta) blocks.push({ key: "cta", h: ctaH, gap: g.gap });
  if (has.validUntil) blocks.push({ key: "validUntil", h: validH, gap: Math.round(g.gap * 0.7) });
  if (has.tagline) blocks.push({ key: "tagline", h: taglineH, gap: Math.round(g.gap * 0.7) });
  const anchors = anchorUp(h - g.margin, blocks);

  // ── Cabeçalho (logo à esquerda, selo à direita) ──────────────────────────
  const topAnchors = anchorDown(g.margin, [
    ...(has.logo ? [{ key: "logo", h: g.logoSize, gap: g.gap }] : []),
  ]);
  const badgeSize = Math.round(w * 0.2);
  const promoBottom = g.margin - Math.round(g.logoSize * 0.18) + badgeSize;
  const headerBottom = Math.max(
    has.logo ? (topAnchors.logo ?? g.margin) + g.logoSize : g.margin,
    has.promo ? promoBottom : g.margin,
  );

  // ── Recomposição geométrica da chamada ───────────────────────────────────
  // A chamada ocupa o espaço entre o cabeçalho e o primeiro bloco da pilha.
  // Quando QR + tagline (e demais blocos) estão presentes, a pilha sobe e a
  // headline é reposicionada para nunca invadir a tagline.
  const stackTop = [
    anchors.tagline,
    anchors.validUntil,
    anchors.cta,
    anchors.contacts,
    anchors.qr,
  ].reduce<number | undefined>((top, value) => {
    if (value === undefined) return top;
    return top === undefined ? value : Math.min(top, value);
  }, undefined);
  const desiredHeadlineTop = Math.round(h * (ctx.density === "airy" ? 0.42 : 0.36));
  const minHeadlineTop = headerBottom + g.gap;
  const maxHeadlineBottom = (stackTop ?? h - g.margin) - g.gap;
  const minHeadlineHeight = Math.max(96, Math.round(h * 0.12));
  let headlineTop = Math.max(desiredHeadlineTop, minHeadlineTop);
  if (maxHeadlineBottom - headlineTop < minHeadlineHeight) {
    headlineTop = Math.max(minHeadlineTop, maxHeadlineBottom - minHeadlineHeight);
  }
  const headlineHeight = Math.max(1, maxHeadlineBottom - headlineTop);

  if (has.logo) {
    nodes.push(
      logo(ctx, {
        id: "logo",
        src: data.logoUrl,
        name: data.businessName,
        x: g.margin,
        y: topAnchors.logo ?? g.margin,
        size: g.logoSize,
        shape: data.logoShape,
        plateColor: "rgba(255,255,255,0.94)",
        monogramBg: ctx.colors.accent,
        monogramColor: ctx.colors.accentInk,
      })!
    );
  }

  if (has.promo && data.promo) {
    nodes.push(
      promoBadge(ctx, {
        id: "promo",
        promo: data.promo,
        x: w - g.margin - badgeSize,
        y: g.margin - Math.round(g.logoSize * 0.18),
        w: badgeSize,
        h: badgeSize,
        fontSize: Math.round(w * 0.045),
        background: ctx.colors.accent,
        color: ctx.colors.accentInk,
        shape: "circle",
        rotate: 4,
      })!
    );
  }

  // ── QR no canto inferior direito ─────────────────────────────────────────
  if (has.qr) {
    nodes.push(
      qr(ctx, {
        id: "qr",
        value: data.qr,
        x: w - g.margin - qrSize,
        y: (anchors.qr ?? h - g.margin),
        size: qrSize,
        radius: 16,
      })!
    );
  }

  // ── Contatos (largura desconta o QR quando ele existe) ───────────────────
  if (has.contacts) {
    const contactsW = g.contentW - (has.qr ? qrSize + 24 : 0);
    nodes.push(
      contact(ctx, {
        id: "contacts",
        parts: [data.whatsapp, data.instagram, data.address],
        x: g.margin,
        y: anchors.contacts ?? h - g.margin,
        w: contactsW,
        fontSize: 26,
        color: ctx.colors.text,
        align: ctx.align,
      })!
    );
  }

  if (has.cta) {
    nodes.push(
      cta(ctx, {
        id: "cta",
        label: data.cta,
        x: ctx.align === "center" ? Math.round((w - ctaW) / 2) : g.margin,
        y: anchors.cta ?? h - g.margin,
        w: ctaW,
        h: ctaH,
        background: ctx.colors.accent,
        color: ctx.colors.accentInk,
        fontSize: 34,
      })!
    );
  }

  if (has.validUntil) {
    nodes.push(
      validUntil(ctx, {
        id: "validUntil",
        value: data.validUntil,
        x: g.margin,
        y: anchors.validUntil ?? h - g.margin,
        w: g.contentW,
        fontSize: 28,
        color: ctx.colors.text,
        background: hexAlpha(ctx.colors.panel, 0.72),
        shape: "pill",
      })!
    );
  }

  if (has.tagline) {
    nodes.push(
      tagline(ctx, {
        id: "tagline",
        value: data.tagline,
        x: g.margin,
        y: anchors.tagline ?? h - g.margin,
        w: g.contentW,
        h: taglineH,
        fontSize: 30,
        color: ctx.colors.muted,
        align: ctx.align,
        fit: true,
        minFontSize: 20,
      })!
    );
  }

  // ── Chamada ancorada no topo (espaço = até o próximo bloco) ──────────────
  if (has.headline) {
    nodes.push(
      headline(ctx, {
        id: "headline",
        value: data.headline,
        highlight: data.highlight,
        x: g.margin,
        y: headlineTop,
        w: g.contentW,
        h: headlineHeight,
        fontSize: Math.round(w * 0.115 * headlineBoost),
        color: ctx.colors.text,
        highlightColor: ctx.colors.accent,
        align: ctx.align,
        fit: true,
        minFontSize: 44,
        accentRule: ctx.visible("headline-rule") !== false,
        lineHeight: 1.05,
      })!
    );
  }

  layers.push(vectorLayer(w, h, nodes));

  // ── Zona de texto (medição de luminância sobre a foto) ───────────────────
  const textZone: Rect = textZoneFrom(
    g,
    [
      has.headline ? headlineTop : undefined,
      anchors.tagline,
      anchors.validUntil,
      anchors.cta,
      anchors.contacts,
    ],
    has.qr ? (anchors.qr ?? h - g.margin) : h - g.margin,
    { x: g.margin, y: headlineTop, w: g.contentW, h: Math.round(h * 0.4) }
  );

  return { layers, textZone, photoRect: photoRectFor(ctx.format, w, h, treatment) };
}

/** `#RRGGBB` + alfa → `rgba(...)` (placa do valid-until sobre a arte). */
function hexAlpha(hex: string, alpha: number): string {
  const m = /^#([0-9A-Fa-f]{6})$/.exec(hex);
  if (!m) return `rgba(0,0,0,${alpha})`;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}
