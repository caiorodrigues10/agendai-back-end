import type { Layer } from "../../src/modules/posts/templates/_engine/types";
import {
  DESIGN_FORMAT_DIMS,
  type DesignFormat,
} from "../../src/modules/posts/templates/_design/spec";
import {
  EMPTY_AREA_WARNING_SLACK_PERCENTAGE_POINTS,
  MAX_EMPTY_AREA_RATIO_BY_FORMAT,
  type DesignFormatKey,
} from "./qa-policy";

export type ContentBox = {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
};

export type EmptyAreaAssessment = {
  ratio: number;
  limitRatio: number;
  slackPercentagePoints: number;
  outcome: "ok" | "warning" | "failure" | "invalid";
};

const CONTENT_IDS = new Set([
  "headline",
  "businessName",
  "logo",
  "contacts",
  "cta",
  "validUntil",
  "services",
  "promo",
  "qr",
  "tagline",
]);

function isVNode(value: unknown): value is { type: string; props: Record<string, unknown> } {
  return Boolean(
    value &&
      typeof value === "object" &&
      "type" in value &&
      "props" in value &&
      (value as { props?: unknown }).props &&
      typeof (value as { props?: unknown }).props === "object",
  );
}

function styleOf(node: unknown): Record<string, unknown> {
  if (!isVNode(node)) return {};
  const style = node.props.style;
  return style && typeof style === "object" ? (style as Record<string, unknown>) : {};
}

function numberStyle(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** Lê translate/scale do wrapper e devolve a caixa visual já transformada. */
function transformedBounds(
  box: { x: number; y: number; w: number; h: number },
  transform: unknown,
): { x: number; y: number; w: number; h: number } {
  if (typeof transform !== "string") return box;
  const match = /translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)\s*scale\((-?[\d.]+)\)/.exec(
    transform,
  );
  if (!match) return box;
  const dx = Number(match[1]);
  const dy = Number(match[2]);
  const scale = Number(match[3]);
  const scaledW = box.w * scale;
  const scaledH = box.h * scale;
  return {
    x: box.x + (box.w - scaledW) / 2 + dx,
    y: box.y + (box.h - scaledH) / 2 + dy,
    w: scaledW,
    h: scaledH,
  };
}

/** Caixas absolutas de primeiro nível: são os blocos posicionados pelo layout. */
export function contentBoxes(layers: Layer[]): ContentBox[] {
  const boxes: ContentBox[] = [];
  for (const layer of layers) {
    if (layer.kind !== "vector") continue;
    const root = layer.node as { props?: { children?: unknown } };
    const children = root.props?.children;
    if (!Array.isArray(children)) continue;
    for (const child of children) {
      if (!isVNode(child)) continue;
      const style = styleOf(child);
      if (style.position !== "absolute") continue;
      const id = child.props["data-design-id"];
      if (typeof id !== "string" || !CONTENT_IDS.has(id)) continue;
      const x = numberStyle(style.left);
      const y = numberStyle(style.top);
      const w = numberStyle(style.width);
      const h = numberStyle(style.height);
      if (x === undefined || y === undefined || w === undefined) continue;
      boxes.push({ id, ...transformedBounds({ x, y, w, h: h ?? 0 }, style.transform) });
    }
  }
  return boxes;
}

/**
 * Fração da altura sem nenhum bloco de conteúdo do dono.
 *
 * Uma linha vertical é considerada ocupada quando existe ao menos um bloco de
 * conteúdo que a intersecta. A métrica independe da posição horizontal e
 * mede o espaço realmente oco entre os blocos, não a área de pixels da foto.
 */
export function emptyAreaRatio(boxes: ContentBox[], format: DesignFormat): number {
  const { h } = DESIGN_FORMAT_DIMS[format];
  const occupied = new Uint8Array(h);
  for (const box of boxes) {
    const top = Math.max(0, Math.floor(box.y));
    const bottom = Math.min(h, Math.ceil(box.y + box.h));
    for (let y = top; y < bottom; y += 1) occupied[y] = 1;
  }
  const empty = occupied.reduce((sum, value) => sum + (value === 0 ? 1 : 0), 0);
  return empty / h;
}

/**
 * Classifica a folga contra o teto vigente do formato.
 *
 * Acima do teto é reprovação. Entre zero e menos de três pontos percentuais de
 * folga é alerta editorial, sem reprovar. A comparação usa o valor bruto; o
 * arredondamento é aplicado apenas na serialização do relatório.
 */
export function assessEmptyAreaRatio(
  ratio: number,
  format: DesignFormatKey,
  warningThresholdPercentagePoints = EMPTY_AREA_WARNING_SLACK_PERCENTAGE_POINTS,
): EmptyAreaAssessment {
  const limitRatio = MAX_EMPTY_AREA_RATIO_BY_FORMAT[format];
  if (!Number.isFinite(ratio) || ratio < 0 || ratio > 1) {
    return {
      ratio,
      limitRatio,
      slackPercentagePoints: Number.NaN,
      outcome: "invalid",
    };
  }
  const slackPercentagePoints = (limitRatio - ratio) * 100;
  const outcome =
    ratio > limitRatio
      ? "failure"
      : slackPercentagePoints < warningThresholdPercentagePoints
        ? "warning"
        : "ok";
  return { ratio, limitRatio, slackPercentagePoints, outcome };
}
