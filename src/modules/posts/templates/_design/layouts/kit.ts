/**
 * Kit dos layouts — geometria por formato, presença de blocos, motivos,
 * foto+scrim e pilhas de âncoras (top-down / bottom-up).
 *
 * Tudo em **frações do canvas** (square1080×1080, portrait 1080×1350,
 * story 1080×1920): o mesmo bloco ocupa proporção equivalente em cada
 * formato e nunca sai da margem.
 */
import type { Layer, Rect } from "../../_engine/types";
import type { DesignFormat, DesignVariant } from "../spec";
import { line, shape, type DesignCtx, type ShapeOptions } from "../primitives";
import type { LayoutPhoto, LayoutTreatment } from "./types";

export type Geo = {
  /** Margem lateral/topo (fração da largura). */
  margin: number;
  /** Espaço vertical entre blocos (fração da altura). */
  gap: number;
  /** Tamanho do bloco de logo. */
  logoSize: number;
  /** Largura da coluna de conteúdo. */
  contentW: number;
};

/** Geometria padrão por formato/densidade (mesma régua do layout Capa). */
export function geoFor(
  format: DesignFormat,
  w: number,
  h: number,
  density: "airy" | "full",
  opts: { marginFactor?: number; gapFactor?: number } = {}
): Geo {
  const margin = Math.round(w * (opts.marginFactor ?? (format === "story" ? 0.07 : 0.06)));
  const base = format === "story" ? 0.022 : 0.028;
  return {
    margin,
    gap: Math.round(h * (opts.gapFactor ?? (density === "airy" ? base * 1.25 : base))),
    logoSize: Math.round(w * 0.14),
    contentW: w - margin * 2,
  };
}

/** Bloco presente: dono preencheu E não ocultou (regra de ouro §1.3). */
export function present(ctx: DesignCtx, id: string, value: string | null | undefined): boolean {
  return Boolean(value?.trim()) && ctx.visible(id) !== false;
}

/** Retângulo da foto por tratamento (default = cobertura total). */
export function photoRectFor(
  format: DesignFormat,
  w: number,
  h: number,
  treatment: LayoutTreatment
): Rect {
  if (treatment === "circle") {
    const d = Math.round(w * 0.56);
    return { x: Math.round((w - d) / 2), y: Math.round(h * 0.1), w: d, h: d };
  }
  if (treatment === "cutout") return { x: 0, y: 0, w, h: Math.round(h * 0.56) };
  return { x: 0, y: 0, w, h };
}

/**
 * Camada de foto + scrim de proteção. `direction` escolhe onde o degradê
 * escurece (default = base, como no Capa); `edgeFade` usa o degradê suave
 * de fotos recortadas (círculo/cutout).
 */
export function photoLayers(
  ctx: DesignCtx,
  photo: LayoutPhoto | null,
  treatment: LayoutTreatment,
  scrim: number,
  rect: Rect,
  opts: { direction?: "down" | "up" | "none"; edgeFade?: boolean } = {}
): Layer[] {
  if (!photo || treatment === "none") return [];
  const layers: Layer[] = [
    {
      kind: "photo",
      src: photo.src,
      ...(photo.fallback ? { fallbackSrc: photo.fallback } : {}),
      rect,
      fit: "cover",
      ...(photo.focal ? { focal: photo.focal } : {}),
      ...(treatment === "circle" ? { mask: "circle" as const } : {}),
      ...(treatment === "duotone" ? { tint: { color: ctx.colors.accent, opacity: 0.4, angle: 135 } } : {}),
    },
  ];

  if (opts.direction === "none") return layers;
  const direction = opts.direction ?? "down";
  const css =
    opts.edgeFade || direction === "up"
      ? direction === "up"
        ? `linear-gradient(0deg, rgba(0,0,0,0) 45%, rgba(0,0,0,${scrim}) 100%)`
        : `linear-gradient(180deg, rgba(0,0,0,0) 55%, rgba(0,0,0,${scrim}) 100%)`
      : `linear-gradient(180deg, rgba(0,0,0,0) 28%, rgba(0,0,0,${Math.max(scrim, 0.35)}) 72%)`;

  layers.push(
    wrapScrim(
      ctx,
      shape(ctx, {
        id: "scrim",
        x: rect.x,
        y: rect.y,
        w: rect.w,
        h: rect.h,
        background: css,
      })
    )
  );
  return layers;
}

/** Scrim como camada vectorial própria (raiz relativa do canvas inteiro). */
function wrapScrim(ctx: DesignCtx, node: unknown): Layer {
  return {
    kind: "vector",
    node: {
      type: "div",
      props: {
        style: { width: ctx.canvas.w, height: ctx.canvas.h, position: "relative" as const },
        children: [node],
      },
    },
  };
}

/** Motivo decorativo (baixa opacidade) — mesmos5 desenhos do Capa. */
export function motifNodes(
  ctx: DesignCtx,
  motif: DesignVariant["motif"],
  w: number,
  h: number
): unknown[] {
  const accent = ctx.colors.accent;
  const m = Math.round(w * 0.05);
  switch (motif) {
    case "lines":
      return [
        line(ctx, { id: "motif-line-1", x: w - m - 220, y: m, w: 220, thickness: 6, color: accent }),
        line(ctx, { id: "motif-line-2", x: w - m - 140, y: m + 20, w: 140, thickness: 6, color: accent }),
      ];
    case "dots": {
      const dots: unknown[] = [];
      for (let i = 0; i < 5; i++) {
        dots.push(
          shape(ctx, {
            id: `motif-dot-${i}`,
            x: w - m - 24 - i * 34,
            y: m + 6,
            w: 16,
            h: 16,
            background: accent,
            radius: 999,
            opacity: 0.75,
          })
        );
      }
      return dots;
    }
    case "diagonal":
      return [
        shape(ctx, {
          id: "motif-diagonal",
          x: -Math.round(w * 0.2),
          y: Math.round(h * 0.08),
          w: Math.round(w * 0.7),
          h: 26,
          background: accent,
          opacity: 0.55,
          rotate: -32,
        }),
      ];
    case "frame":
      return [
        shape(ctx, {
          id: "motif-frame",
          x: m,
          y: m,
          w: w - m * 2,
          h: h - m * 2,
          background: "transparent",
          radius: 28,
          border: `4px solid ${accent}`,
          opacity: 0.55,
        }),
      ];
    case "texture": {
      const specks: unknown[] = [];
      for (let i = 0; i < 9; i++) {
        specks.push(
          shape(ctx, {
            id: `motif-speck-${i}`,
            x: m + ((i * 97) % (w - m * 2)),
            y: m + ((i * 211) % (h - m * 2)),
            w: 10,
            h: 10,
            background: accent,
            radius: 999,
            opacity: 0.35,
          })
        );
      }
      return specks;
    }
    default:
      return [];
  }
}

export type AnchorBlock = {
  key: string;
  /** Altura do bloco (px). */
  h: number;
  /** Espaço ABAIXO dele (para o próximo bloco subindo). */
  gap?: number;
};

/**
 * Pilha de baixo para cima: devolve o topo (y) de cada bloco, começando em
 * `bottom` e subindo. Só passe blocos PRESENTES — espaço reservado é buraco.
 */
export function anchorUp(bottom: number, blocks: AnchorBlock[]): Record<string, number> {
  const anchors: Record<string, number> = {};
  let cursor = bottom;
  for (const block of blocks) {
    cursor -= block.h;
    anchors[block.key] = cursor;
    cursor -= block.gap ?? 0;
  }
  return anchors;
}

/** Pilha de cima para baixo (topo do canvas → y de cada bloco). */
export function anchorDown(top: number, blocks: AnchorBlock[]): Record<string, number> {
  const anchors: Record<string, number> = {};
  let cursor = top;
  for (const block of blocks) {
    anchors[block.key] = cursor;
    cursor += block.h + (block.gap ?? 0);
  }
  return anchors;
}

/**
 * Zona de texto (para medição de luminância) a partir dos âncoras usados:
 * menor topo entre os blocos presentes até a base indicada.
 */
export function textZoneFrom(
  g: { margin: number; contentW: number },
  tops: Array<number | undefined>,
  bottom: number,
  fallback: Rect
): Rect {
  const defined = tops.filter((v): v is number => v !== undefined);
  if (!defined.length) return fallback;
  const top = Math.min(...defined);
  return { x: g.margin, y: top, w: g.contentW, h: Math.max(80, bottom - top) };
}

/** Envolvente `vector` de uma lista de nós (canvas inteiro). */
export function vectorLayer(w: number, h: number, nodes: unknown[]): Layer {
  return {
    kind: "vector",
    node: {
      type: "div",
      props: { style: { width: w, height: h, position: "relative" as const }, children: nodes },
    },
  };
}

export type { ShapeOptions };
