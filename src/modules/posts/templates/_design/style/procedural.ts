/**
 * Fundos e decoração 100% procedurais do sistema de estilo rico.
 *
 * Não há imagem, asset remoto, gradient de foto ou rasterização: apenas
 * formas SVG/CSS geradas por uma semente determinística. As camadas são
 * absolutas e não reservam espaço para conteúdo.
 */
import { h, type VNode } from "../../_shared/h";
import type { DesignColors } from "../primitives/shared";

export const STYLE_PATTERNS = ["none", "dots", "lines", "grid", "waves"] as const;
export type StylePattern = (typeof STYLE_PATTERNS)[number];

export const STYLE_TEXTURES = ["none", "grain", "paper", "halftone"] as const;
export type StyleTexture = (typeof STYLE_TEXTURES)[number];

export type ProceduralBackgroundOptions = {
  canvas: { w: number; h: number };
  colors: DesignColors;
  pattern: StylePattern;
  texture: StyleTexture;
  /** 0..100. Zero remove todas as camadas. */
  intensity: number;
  /** Semente textual; a mesma semente produz sempre os mesmos pixels. */
  seed: string;
};

function seededRandom(seed: string): () => number {
  let hash = 2166136261;
  for (const character of seed) {
    hash ^= character.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return () => {
    hash += 0x6d2b79f5;
    let value = hash;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function clampIntensity(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
}

function rootLayer(
  canvas: { w: number; h: number },
  children: VNode[],
  key: string,
): VNode {
  return h(
    "div",
    {
      key,
      style: {
        position: "absolute",
        left: 0,
        top: 0,
        width: canvas.w,
        height: canvas.h,
        overflow: "hidden",
      },
    },
    ...children,
  );
}

function buildDots(
  canvas: { w: number; h: number },
  color: string,
  opacity: number,
  random: () => number,
): VNode[] {
  const columns = canvas.w >= 1080 ? 7 : 5;
  const rows = Math.ceil(canvas.h / 150);
  const gapX = canvas.w / (columns + 1);
  const gapY = canvas.h / (rows + 1);
  const nodes: VNode[] = [];
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const size = 4 + Math.round(random() * 5);
      nodes.push(
        h("div", {
          key: `dot-${row}-${column}`,
          style: {
            position: "absolute",
            left: Math.round(gapX * (column + 1) - size / 2),
            top: Math.round(gapY * (row + 1) - size / 2),
            width: size,
            height: size,
            borderRadius: "50%",
            background: color,
            opacity,
          },
        }),
      );
    }
  }
  return nodes;
}

function buildLines(
  canvas: { w: number; h: number },
  color: string,
  opacity: number,
  random: () => number,
): VNode[] {
  const count = 9;
  const nodes: VNode[] = [];
  for (let index = 0; index < count; index += 1) {
    const width = 2 + Math.round(random() * 3);
    const length = Math.round(canvas.h * (0.55 + random() * 0.35));
    const left = Math.round(((index + 0.5) / count) * canvas.w);
    const top = Math.round(random() * Math.max(1, canvas.h - length * 0.35));
    nodes.push(
      h("div", {
        key: `line-${index}`,
        style: {
          position: "absolute",
          left,
          top,
          width,
          height: length,
          borderRadius: width,
          background: color,
          opacity,
          transform: "rotate(18deg)",
          transformOrigin: "center center",
        },
      }),
    );
  }
  return nodes;
}

function buildGrid(
  canvas: { w: number; h: number },
  color: string,
  opacity: number,
): VNode[] {
  const nodes: VNode[] = [];
  const columns = 6;
  const rows = Math.max(6, Math.ceil(canvas.h / 180));
  for (let column = 1; column < columns; column += 1) {
    const left = Math.round((canvas.w / columns) * column);
    nodes.push(
      h("div", {
        key: `grid-v-${column}`,
        style: {
          position: "absolute",
          left,
          top: 0,
          width: 1,
          height: canvas.h,
          background: color,
          opacity,
        },
      }),
    );
  }
  for (let row = 1; row < rows; row += 1) {
    const top = Math.round((canvas.h / rows) * row);
    nodes.push(
      h("div", {
        key: `grid-h-${row}`,
        style: {
          position: "absolute",
          left: 0,
          top,
          width: canvas.w,
          height: 1,
          background: color,
          opacity,
        },
      }),
    );
  }
  return nodes;
}

function buildWaves(
  canvas: { w: number; h: number },
  color: string,
  opacity: number,
  random: () => number,
): VNode[] {
  const nodes: VNode[] = [];
  const waveCount = 4;
  for (let index = 0; index < waveCount; index += 1) {
    const baseline = canvas.h * (0.18 + index * 0.22);
    const amplitude = 28 + random() * 46;
    const phase = random() * Math.PI * 2;
    let path = `M 0 ${baseline.toFixed(2)}`;
    const segments = 8;
    for (let segment = 1; segment <= segments; segment += 1) {
      const x = (canvas.w / segments) * segment;
      const y =
        baseline +
        Math.sin(phase + (segment / segments) * Math.PI * 2) * amplitude;
      const controlX = x - canvas.w / segments / 2;
      path += ` Q ${controlX.toFixed(2)} ${y.toFixed(2)} ${x.toFixed(2)} ${y.toFixed(2)}`;
    }
    nodes.push(
      h(
        "svg",
        {
          key: `wave-${index}`,
          width: canvas.w,
          height: canvas.h,
          viewBox: `0 0 ${canvas.w} ${canvas.h}`,
          style: { position: "absolute", left: 0, top: 0 },
        },
        h("path", {
          d: path,
          fill: "none",
          stroke: color,
          strokeWidth: 3,
          strokeLinecap: "round",
          opacity,
        }),
      ),
    );
  }
  return nodes;
}

function buildGrain(
  canvas: { w: number; h: number },
  color: string,
  opacity: number,
  random: () => number,
): VNode[] {
  const count = 110;
  const nodes: VNode[] = [];
  for (let index = 0; index < count; index += 1) {
    const size = 1 + Math.round(random() * 2);
    nodes.push(
      h("div", {
        key: `grain-${index}`,
        style: {
          position: "absolute",
          left: Math.round(random() * canvas.w),
          top: Math.round(random() * canvas.h),
          width: size,
          height: size,
          borderRadius: "50%",
          background: color,
          opacity: opacity * (0.45 + random() * 0.55),
        },
      }),
    );
  }
  return nodes;
}

function buildPaper(
  canvas: { w: number; h: number },
  color: string,
  opacity: number,
  random: () => number,
): VNode[] {
  const count = 28;
  const nodes: VNode[] = [];
  for (let index = 0; index < count; index += 1) {
    const horizontal = index % 2 === 0;
    const length = 40 + random() * 120;
    nodes.push(
      h("div", {
        key: `paper-${index}`,
        style: {
          position: "absolute",
          left: Math.round(random() * canvas.w),
          top: Math.round(random() * canvas.h),
          width: horizontal ? length : 1,
          height: horizontal ? 1 : length,
          background: color,
          opacity: opacity * (0.35 + random() * 0.45),
          transform: horizontal ? "rotate(-8deg)" : "rotate(8deg)",
        },
      }),
    );
  }
  return nodes;
}

function buildHalftone(
  canvas: { w: number; h: number },
  color: string,
  opacity: number,
): VNode[] {
  const nodes: VNode[] = [];
  const columns = 12;
  const rows = Math.ceil(canvas.h / 90);
  const gapX = canvas.w / columns;
  const gapY = canvas.h / rows;
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const size = Math.max(2, Math.round((column + 1) * 0.9));
      nodes.push(
        h("div", {
          key: `halftone-${row}-${column}`,
          style: {
            position: "absolute",
            left: Math.round(gapX * column),
            top: Math.round(gapY * row),
            width: size,
            height: size,
            borderRadius: "50%",
            background: color,
            opacity,
          },
        }),
      );
    }
  }
  return nodes;
}

export function buildProceduralBackground(
  options: ProceduralBackgroundOptions,
): VNode[] {
  const intensity = clampIntensity(options.intensity);
  if (intensity === 0) return [];

  const random = seededRandom(options.seed);
  const layers: VNode[] = [];
  const patternOpacity = Math.min(0.24, 0.05 + intensity / 500);
  const textureOpacity = Math.min(0.18, 0.025 + intensity / 650);
  const patternColor = options.colors.accent;
  const textureColor = options.colors.muted;

  if (options.pattern !== "none") {
    const children =
      options.pattern === "dots"
        ? buildDots(options.canvas, patternColor, patternOpacity, random)
        : options.pattern === "lines"
          ? buildLines(options.canvas, patternColor, patternOpacity, random)
          : options.pattern === "grid"
            ? buildGrid(options.canvas, patternColor, patternOpacity)
            : buildWaves(options.canvas, patternColor, patternOpacity, random);
    layers.push(rootLayer(options.canvas, children, `style-pattern-${options.pattern}`));
  }

  if (options.texture !== "none") {
    const children =
      options.texture === "grain"
        ? buildGrain(options.canvas, textureColor, textureOpacity, random)
        : options.texture === "paper"
          ? buildPaper(options.canvas, textureColor, textureOpacity, random)
          : buildHalftone(options.canvas, textureColor, textureOpacity);
    layers.push(rootLayer(options.canvas, children, `style-texture-${options.texture}`));
  }

  return layers;
}
