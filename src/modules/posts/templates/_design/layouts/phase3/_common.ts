/**
 * Utilitários privados das famílias do lote A (Fase A / Design v3).
 *
 * As quatro famílias compartilham apenas a política de presença, a
 * geometria da lista de 1–8 serviços e os primitivas procedurais do novo
 * sistema de estilo. A composição continua específica em cada arquivo.
 */
import { h } from "../../../_shared/h";
import type { Layer, Rect } from "../../../_engine/types";
import {
  contact,
  promoBadge,
  promoLabel,
  servicesList,
  shape,
  type BadgeOptions,
  type ContactOptions,
  type ServicesListOptions,
} from "../../primitives";
import type { DesignCtx } from "../../primitives/shared";
import { phase2Headline as phase3Headline } from "../phase2/_common";
import { vectorLayer } from "../kit";
import type { LayoutArgs, LayoutData } from "../types";

export type Phase3Presence = {
  logo: boolean;
  businessName: boolean;
  headline: boolean;
  highlight: boolean;
  tagline: boolean;
  cta: boolean;
  validUntil: boolean;
  qr: boolean;
  contacts: boolean;
  services: boolean;
  promo: boolean;
};

export type Phase3ServiceItem = NonNullable<LayoutData["services"]>[number];

export function phase3Services(data: LayoutData): Phase3ServiceItem[] {
  return (data.services ?? [])
    .filter((item) => Boolean(item?.name?.trim()))
    .slice(0, 8);
}

export function phase3Presence(args: LayoutArgs): Phase3Presence {
  const { ctx, data } = args;
  const services = phase3Services(data);
  const promoText = data.promo ? promoLabel(data.promo) : "";
  return {
    logo:
      ctx.visible("logo") !== false &&
      (Boolean(data.logoUrl?.trim()) || Boolean(data.businessName?.trim())),
    businessName: ctx.visible("businessName") !== false && Boolean(data.businessName?.trim()),
    headline: ctx.visible("headline") !== false && Boolean(data.headline?.trim()),
    highlight: ctx.visible("highlight") !== false && Boolean(data.highlight?.trim()),
    tagline: ctx.visible("tagline") !== false && Boolean(data.tagline?.trim()),
    cta: ctx.visible("cta") !== false && Boolean(data.cta?.trim()),
    validUntil: ctx.visible("validUntil") !== false && Boolean(data.validUntil?.trim()),
    qr: ctx.visible("qr") !== false && Boolean(data.qr?.trim()),
    contacts:
      ctx.visible("contacts") !== false &&
      (Boolean(data.whatsapp?.trim()) ||
        Boolean(data.instagram?.trim()) ||
        Boolean(data.address?.trim())),
    services: ctx.visible("services") !== false && services.length > 0,
    promo: ctx.visible("promo") !== false && Boolean(promoText.trim()),
  };
}

/** Métrica da lista para 1–8 serviços, limitada à altura realmente disponível. */
export function phase3ServiceMetrics(
  ctx: DesignCtx,
  count: number,
  availableHeight: number,
  panel = true,
) {
  const padding = panel ? 56 : 0;
  const minRowHeight = ctx.format === "story" ? 38 : ctx.format === "portrait" ? 28 : 24;
  const maxRowHeight = ctx.format === "story" ? 120 : ctx.format === "portrait" ? 84 : 72;
  const maxFontSize = ctx.format === "story" ? 32 : ctx.format === "portrait" ? 26 : 24;
  const usableHeight = Math.max(0, availableHeight - padding);
  const rowHeight = Math.round(
    Math.min(maxRowHeight, Math.max(minRowHeight, usableHeight / Math.max(1, count))),
  );
  const scale = Math.max(1, ctx.textScale);
  const maxBase = Math.max(18, Math.floor((rowHeight * 0.42) / scale));
  const fontSize = Math.max(18, Math.min(maxFontSize, maxBase));
  return {
    rowHeight,
    fontSize,
    height: count * rowHeight,
    blockHeight: count * rowHeight + padding,
  };
}

export type Phase3ServiceAllocation = {
  y: number;
  availableHeight: number;
  reduction: number;
  metrics: ReturnType<typeof phase3ServiceMetrics>;
};

/**
 * Reserva a lista antes do rodapé e fecha a faixa superior quando 8 serviços
 * não cabem. A redução é devolvida ao layout para que nenhum texto fique
 * sobre a lista. Sem serviço, o chamador não reserva nem desenha nada.
 */
export function phase3AllocateServices(
  ctx: DesignCtx,
  opts: {
    count: number;
    preferredY: number;
    footerTop: number;
    gap: number;
    panel?: boolean;
  },
): Phase3ServiceAllocation {
  const panel = opts.panel ?? true;
  const padding = panel ? 56 : 0;
  const minRowHeight = ctx.format === "story" ? 38 : ctx.format === "portrait" ? 28 : 24;
  const minimumHeight = opts.count * minRowHeight + padding;
  const preferredAvailable = Math.max(0, opts.footerTop - opts.gap - opts.preferredY);
  const reduction = Math.max(0, minimumHeight - preferredAvailable);
  const y = opts.preferredY - reduction;
  const availableHeight = Math.max(0, opts.footerTop - opts.gap - y);
  return {
    y,
    availableHeight,
    reduction,
    metrics: phase3ServiceMetrics(ctx, opts.count, availableHeight, panel),
  };
}

export function phase3ServicesNode(
  ctx: DesignCtx,
  opts: {
    items: Phase3ServiceItem[];
    x: number;
    y: number;
    w: number;
    availableHeight: number;
    panel?: boolean;
    divider?: boolean;
  },
) {
  if (!opts.items.length) return null;
  const metrics = phase3ServiceMetrics(
    ctx,
    opts.items.length,
    opts.availableHeight,
    opts.panel ?? true,
  );
  const options: ServicesListOptions = {
    id: "services",
    items: opts.items,
    x: opts.x,
    y: opts.y,
    w: opts.w,
    rowHeight: metrics.rowHeight,
    fontSize: metrics.fontSize,
    panel: opts.panel ?? true,
    background: ctx.colors.panel,
    color: ctx.colors.text,
    priceColor: ctx.colors.accent,
    accentColor: ctx.colors.accent,
    radius: ctx.style.radius,
    align: ctx.align,
    divider: opts.divider ?? true,
  };
  return servicesList(ctx, options);
}

/** Contato em uma linha, com todos os dados realmente fornecidos. */
export function phase3ContactsNode(
  ctx: DesignCtx,
  data: LayoutData,
  opts: { x: number; y: number; w: number; fontSize?: number; align?: "left" | "center" | "right" },
) {
  const parts = [data.whatsapp, data.instagram, data.address].filter(
    (part): part is string => Boolean(part?.trim()),
  );
  if (!parts.length) return null;
  const options: ContactOptions = {
    id: "contacts",
    parts,
    x: opts.x,
    y: opts.y,
    w: opts.w,
    fontSize: opts.fontSize ?? Math.round(ctx.canvas.w * 0.02),
    color: ctx.colors.muted,
    align: opts.align ?? ctx.align,
  };
  return contact(ctx, options);
}

/** Selo/promoção no formato escolhido pelo token de estilo. */
export function phase3PromoNode(
  ctx: DesignCtx,
  data: LayoutData,
  opts: {
    x: number;
    y: number;
    w: number;
    h?: number;
    fontSize?: number;
    background?: string;
    color?: string;
  },
) {
  if (!data.promo) return null;
  const badgeShape = ctx.style.badge ?? "pill";
  const options: BadgeOptions = {
    id: "promo",
    label: promoLabel(data.promo, badgeShape === "circle"),
    x: opts.x,
    y: opts.y,
    w: opts.w,
    ...(opts.h ? { h: opts.h } : {}),
    ...(opts.fontSize ? { fontSize: opts.fontSize } : {}),
    background: opts.background ?? ctx.colors.accent,
    color: opts.color ?? ctx.colors.accentInk,
    shape: badgeShape,
    role: "heading",
    ...(badgeShape === "ribbon" ? { rotate: -3 } : {}),
  };
  return promoBadge(ctx, { ...options, promo: data.promo });
}

export { phase3Headline };

/** Opacidade visual do padrão/textura a partir da intensidade 0–100. */
function styleOpacity(ctx: DesignCtx): number {
  return Math.max(0.04, Math.min(0.28, ctx.style.background.intensity / 420));
}

function absoluteNode(
  style: Record<string, unknown>,
): unknown {
  return h("div", { style: { position: "absolute", ...style } });
}

/**
 * Camada procedural de fundo. É desenhada antes da foto; nenhum asset de
 * cliente, fonte remota ou CSS arbitrário entra aqui.
 */
export function phase3BackgroundLayers(ctx: DesignCtx): Layer[] {
  const { w, h } = ctx.canvas;
  const nodes: unknown[] = [];
  const opacity = styleOpacity(ctx);
  const accent = ctx.colors.accent;
  const muted = ctx.colors.muted;
  const pattern = ctx.style.background.pattern;
  const texture = ctx.style.background.texture;

  if (pattern === "dots") {
    const size = Math.max(8, Math.round(w * 0.012));
    for (let row = 0; row < 9; row += 1) {
      for (let column = 0; column < 7; column += 1) {
        nodes.push(
          absoluteNode({
            left: Math.round((column + 0.5) * (w / 7) - size / 2),
            top: Math.round((row + 0.5) * (h / 9) - size / 2),
            width: size,
            height: size,
            borderRadius: "50%",
            background: accent,
            opacity: opacity * 0.8,
          }),
        );
      }
    }
  } else if (pattern === "lines") {
    for (let index = 0; index < 14; index += 1) {
      nodes.push(
        absoluteNode({
          left: Math.round(w * 0.06),
          top: Math.round((index + 1) * (h / 15)),
          width: Math.round(w * 0.88),
          height: Math.max(2, Math.round(w * 0.003)),
          background: accent,
          opacity: opacity * 0.75,
          transform: index % 2 === 0 ? "rotate(-3deg)" : "rotate(3deg)",
          transformOrigin: "center center",
        }),
      );
    }
  } else if (pattern === "grid") {
    for (let column = 1; column < 7; column += 1) {
      nodes.push(
        absoluteNode({
          left: Math.round((column * w) / 7),
          top: 0,
          width: Math.max(2, Math.round(w * 0.002)),
          height: h,
          background: accent,
          opacity: opacity * 0.6,
        }),
      );
    }
    for (let row = 1; row < 11; row += 1) {
      nodes.push(
        absoluteNode({
          left: 0,
          top: Math.round((row * h) / 11),
          width: w,
          height: Math.max(2, Math.round(w * 0.002)),
          background: accent,
          opacity: opacity * 0.6,
        }),
      );
    }
  } else if (pattern === "waves") {
    for (let index = 0; index < 9; index += 1) {
      nodes.push(
        absoluteNode({
          left: Math.round(-w * 0.15 + index * w * 0.12),
          top: Math.round(h * 0.08 + index * h * 0.1),
          width: Math.round(w * 1.15),
          height: Math.round(h * 0.12),
          borderRadius: "50%",
          border: `${Math.max(3, Math.round(w * 0.006))} solid ${accent}`,
          opacity: opacity * 0.72,
          transform: "rotate(-8deg)",
        }),
      );
    }
  }

  if (texture === "grain") {
    for (let index = 0; index < 42; index += 1) {
      const size = 3 + (index % 4);
      nodes.push(
        absoluteNode({
          left: (index * 83) % Math.max(1, w - size),
          top: (index * 149) % Math.max(1, h - size),
          width: size,
          height: size,
          borderRadius: "50%",
          background: muted,
          opacity: opacity * 0.9,
        }),
      );
    }
  } else if (texture === "paper") {
    for (let index = 0; index < 22; index += 1) {
      nodes.push(
        absoluteNode({
          left: (index * 97) % Math.max(1, w - 80),
          top: (index * 173) % Math.max(1, h - 8),
          width: 44 + (index % 5) * 12,
          height: 3,
          background: muted,
          opacity: opacity * 0.62,
          transform: "rotate(-18deg)",
        }),
      );
    }
  } else if (texture === "halftone") {
    for (let row = 0; row < 10; row += 1) {
      for (let column = 0; column < 9; column += 1) {
        const size = 4 + ((row + column) % 4) * 3;
        nodes.push(
          absoluteNode({
            left: Math.round((column + 0.4) * (w / 9)),
            top: Math.round((row + 0.4) * (h / 10)),
            width: size,
            height: size,
            borderRadius: "50%",
            background: muted,
            opacity: opacity * 0.65,
          }),
        );
      }
    }
  }

  return nodes.length ? [vectorLayer(w, h, nodes)] : [];
}

/** Moldura fechada por tokens; os cantos são apenas geometria procedural. */
export function phase3FrameNodes(
  ctx: DesignCtx,
  opts: { defaultFrame?: "none" | "line" | "double" | "corners"; margin?: number } = {},
): unknown[] {
  const { w, h } = ctx.canvas;
  const frame = ctx.style.frame ?? opts.defaultFrame ?? "none";
  if (frame === "none") return [];
  const margin = opts.margin ?? Math.round(w * 0.035);
  const accent = ctx.colors.accent;
  const nodes: unknown[] = [];
  if (frame === "line" || frame === "double") {
    nodes.push(
      absoluteNode({
        left: margin,
        top: margin,
        width: w - margin * 2,
        height: h - margin * 2,
        border: `${Math.max(3, Math.round(w * 0.004))} solid ${accent}`,
        borderRadius: ctx.style.radius,
        opacity: 0.72,
      }),
    );
    if (frame === "double") {
      const inset = margin + Math.round(w * 0.018);
      nodes.push(
        absoluteNode({
          left: inset,
          top: inset,
          width: w - inset * 2,
          height: h - inset * 2,
          border: `${Math.max(2, Math.round(w * 0.002))} solid ${accent}`,
          borderRadius: Math.max(0, ctx.style.radius - 6),
          opacity: 0.52,
        }),
      );
    }
  } else if (frame === "corners") {
    const length = Math.round(w * 0.14);
    const thickness = Math.max(4, Math.round(w * 0.008));
    const positions = [
      { left: margin, top: margin, horizontal: true, right: false },
      { left: w - margin - length, top: margin, horizontal: true, right: false },
      { left: margin, top: h - margin - thickness, horizontal: true, right: false },
      { left: w - margin - length, top: h - margin - thickness, horizontal: true, right: false },
      { left: margin, top: margin, horizontal: false, right: false },
      { left: w - margin - thickness, top: margin, horizontal: false, right: false },
      { left: margin, top: h - margin - length, horizontal: false, right: false },
      { left: w - margin - thickness, top: h - margin - length, horizontal: false, right: false },
    ];
    for (const position of positions) {
      nodes.push(
        absoluteNode({
          left: position.left,
          top: position.top,
          width: position.horizontal ? length : thickness,
          height: position.horizontal ? thickness : length,
          background: accent,
          opacity: 0.82,
        }),
      );
    }
  }
  return nodes;
}

/** Retângulo reutilizável para testes e para o photoRect explícito. */
export function phase3Rect(x: number, y: number, w: number, h: number): Rect {
  return { x, y, w, h };
}

/** Superfície decorativa sem id de conteúdo (não entra no gate de colisão). */
export function phase3Surface(
  ctx: DesignCtx,
  id: string,
  rect: Rect,
  opts: { radius?: number; opacity?: number; border?: string; background?: string } = {},
) {
  return shape(ctx, {
    id,
    x: rect.x,
    y: rect.y,
    w: rect.w,
    h: rect.h,
    background: opts.background ?? ctx.colors.panel,
    radius: opts.radius ?? ctx.style.radius,
    ...(opts.opacity !== undefined ? { opacity: opts.opacity } : {}),
    ...(opts.border ? { border: opts.border } : {}),
  });
}
