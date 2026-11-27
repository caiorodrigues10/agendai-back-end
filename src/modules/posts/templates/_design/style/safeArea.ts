/**
 * Áreas seguras das famílias novas.
 *
 * São margens determinísticas de composição, não áreas reservadas para
 * conteúdo: um bloco sem dado continua não renderizando e não ocupa espaço.
 */
import { DESIGN_FORMAT_DIMS, type DesignFormat } from "../spec";

export type SafeArea = {
  left: number;
  top: number;
  right: number;
  bottom: number;
};

export type SafeContentBox = {
  x: number;
  y: number;
  w: number;
  h: number;
};

export const SAFE_AREA_BY_FORMAT = {
  square: { left: 72, top: 72, right: 72, bottom: 72 },
  portrait: { left: 78, top: 78, right: 78, bottom: 90 },
  story: { left: 84, top: 96, right: 84, bottom: 132 },
} as const satisfies Record<DesignFormat, SafeArea>;

export function getSafeArea(format: DesignFormat): SafeArea {
  return SAFE_AREA_BY_FORMAT[format];
}

export function getSafeContentBox(format: DesignFormat): SafeContentBox {
  const canvas = DESIGN_FORMAT_DIMS[format];
  const safe = getSafeArea(format);
  return {
    x: safe.left,
    y: safe.top,
    w: canvas.w - safe.left - safe.right,
    h: canvas.h - safe.top - safe.bottom,
  };
}

/** Reduz uma caixa para caber na área segura, sem inverter seus eixos. */
export function clampToSafeArea(
  rect: SafeContentBox,
  format: DesignFormat,
): SafeContentBox {
  const safe = getSafeContentBox(format);
  const x = Math.max(safe.x, Math.min(rect.x, safe.x + safe.w));
  const y = Math.max(safe.y, Math.min(rect.y, safe.y + safe.h));
  return {
    x,
    y,
    w: Math.max(0, Math.min(rect.w, safe.x + safe.w - x)),
    h: Math.max(0, Math.min(rect.h, safe.y + safe.h - y)),
  };
}

export function isInsideSafeArea(rect: SafeContentBox, format: DesignFormat): boolean {
  const safe = getSafeContentBox(format);
  return (
    rect.x >= safe.x &&
    rect.y >= safe.y &&
    rect.w >= 0 &&
    rect.h >= 0 &&
    rect.x + rect.w <= safe.x + safe.w + 0.001 &&
    rect.y + rect.h <= safe.y + safe.h + 0.001
  );
}

export type SafeGrid = {
  columns: number;
  gap: number;
  columnWidth: number;
};

export function getSafeGrid(format: DesignFormat, columns = 2): SafeGrid {
  const safe = getSafeContentBox(format);
  const count = Math.max(1, Math.floor(columns));
  const gap = format === "story" ? 24 : 20;
  return {
    columns: count,
    gap,
    columnWidth: Math.floor((safe.w - gap * (count - 1)) / count),
  };
}
