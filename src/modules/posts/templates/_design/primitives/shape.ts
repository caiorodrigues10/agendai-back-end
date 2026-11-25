/**
 * Primitiva Shape — retângulos, cantos, linhas, degradês e motivos.
 *
 * `background` aceita cor sólida ou `linear-gradient(...)` (satori já
 * suporta; o resolve cuida de montar o CSS a partir do override).
 */
import { h, type VNode } from "../../_shared/h";
import { isHidden, wrapElement, type DesignCtx } from "./shared";

export type ShapeOptions = {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Cor sólida ou CSS de degradê. */
  background: string;
  radius?: number;
  opacity?: number;
  /** Borda (ex.: moldura tracejada do vale-presente). */
  border?: string;
  /** Rotação em graus (faixa diagonal). */
  rotate?: number;
};

export function shape(ctx: DesignCtx, opts: ShapeOptions): VNode | null {
  if (isHidden(ctx, opts.id)) return null;
  return wrapElement(
    ctx,
    opts.id,
    { x: opts.x, y: opts.y, w: opts.w, h: opts.h },
    null,
    {
      background: opts.background,
      ...(opts.radius !== undefined ? { borderRadius: opts.radius } : {}),
      ...(opts.opacity !== undefined ? { opacity: opts.opacity } : {}),
      ...(opts.border !== undefined ? { border: opts.border } : {}),
      ...(opts.rotate !== undefined
        ? { transform: `rotate(${opts.rotate}deg)`, transformOrigin: "center center" }
        : {}),
    }
  );
}

export type LineOptions = {
  id: string;
  x: number;
  y: number;
  w: number;
  thickness?: number;
  color: string;
  /** Linha de acento curta sob a chamada. */
  radius?: number;
};

/** Linha horizontal fina (motivo "lines" / régua de acento). */
export function line(ctx: DesignCtx, opts: LineOptions): VNode | null {
  if (isHidden(ctx, opts.id)) return null;
  return shape(ctx, {
    id: opts.id,
    x: opts.x,
    y: opts.y,
    w: opts.w,
    h: opts.thickness ?? 4,
    background: opts.color,
    radius: opts.radius ?? 999,
  });
}
