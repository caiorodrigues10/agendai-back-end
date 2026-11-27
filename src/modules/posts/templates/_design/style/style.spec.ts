import { describe, expect, it } from "vitest";
import { DESIGN_FORMAT_DIMS, type DesignFormat } from "../spec";
import {
  buildProceduralBackground,
  STYLE_PATTERNS,
  STYLE_TEXTURES,
} from "./procedural";
import {
  clampToSafeArea,
  getSafeContentBox,
  getSafeGrid,
  isInsideSafeArea,
} from "./safeArea";
import { DEFAULT_RICH_STYLE, normalizeRichStyle } from "./types";

const colors = {
  bg: "#F4EFE6",
  panel: "#F4EFE6",
  accent: "#8A5A2B",
  accentInk: "#FFFFFF",
  text: "#221B12",
  muted: "#6F6455",
};

describe("áreas seguras", () => {
  it("mantém uma caixa útil positiva e contida em cada formato", () => {
    for (const format of Object.keys(DESIGN_FORMAT_DIMS) as DesignFormat[]) {
      const canvas = DESIGN_FORMAT_DIMS[format];
      const safe = getSafeContentBox(format);
      expect(safe.w).toBeGreaterThan(0);
      expect(safe.h).toBeGreaterThan(0);
      expect(safe.x).toBeGreaterThanOrEqual(0);
      expect(safe.y).toBeGreaterThanOrEqual(0);
      expect(safe.x + safe.w).toBeLessThanOrEqual(canvas.w);
      expect(safe.y + safe.h).toBeLessThanOrEqual(canvas.h);
      expect(isInsideSafeArea(safe, format)).toBe(true);
    }
  });

  it("limita caixas fora da área sem inverter eixos", () => {
    const clamped = clampToSafeArea(
      { x: -100, y: 5000, w: 2000, h: 9000 },
      "square",
    );
    expect(clamped.w).toBeGreaterThanOrEqual(0);
    expect(clamped.h).toBeGreaterThanOrEqual(0);
    expect(isInsideSafeArea(clamped, "square")).toBe(true);
  });

  it("calcula grades determinísticas sem sobrepor colunas", () => {
    const grid = getSafeGrid("portrait", 2);
    expect(grid.columns).toBe(2);
    expect(grid.gap).toBeGreaterThan(0);
    expect(grid.columnWidth * 2 + grid.gap).toBeLessThanOrEqual(getSafeContentBox("portrait").w);
  });
});

describe("fundos procedurais", () => {
  it("não cria camada com intensidade zero", () => {
    const layers = buildProceduralBackground({
      canvas: DESIGN_FORMAT_DIMS.square,
      colors,
      pattern: "grid",
      texture: "grain",
      intensity: 0,
      seed: "barbershop-grade-modular-square",
    });
    expect(layers).toEqual([]);
  });

  it("gera todas as combinações de padrão e textura sem asset externo", () => {
    for (const pattern of STYLE_PATTERNS) {
      for (const texture of STYLE_TEXTURES) {
        const layers = buildProceduralBackground({
          canvas: DESIGN_FORMAT_DIMS.portrait,
          colors,
          pattern,
          texture,
          intensity: 45,
          seed: `seed-${pattern}-${texture}`,
        });
        const serialized = JSON.stringify(layers);
        expect(serialized).not.toMatch(/https?:/u);
        expect(serialized).not.toContain("url(");
        expect(serialized).not.toContain("<image");
        expect(layers.length).toBe((pattern === "none" ? 0 : 1) + (texture === "none" ? 0 : 1));
        for (const layer of layers) {
          expect(layer.props.style).toMatchObject({
            position: "absolute",
            width: DESIGN_FORMAT_DIMS.portrait.w,
            height: DESIGN_FORMAT_DIMS.portrait.h,
          });
        }
      }
    }
  });

  it("é determinístico para a mesma semente", () => {
    const options = {
      canvas: DESIGN_FORMAT_DIMS.story,
      colors,
      pattern: "waves" as const,
      texture: "halftone" as const,
      intensity: 70,
      seed: "stable-seed",
    };
    expect(buildProceduralBackground(options)).toEqual(buildProceduralBackground(options));
  });
});

describe("tokens de estilo rico", () => {
  it("normaliza limites e preserva defaults quando ausente", () => {
    expect(normalizeRichStyle()).toEqual(DEFAULT_RICH_STYLE);
    expect(normalizeRichStyle(null)).toEqual(DEFAULT_RICH_STYLE);
    expect(
      normalizeRichStyle({
        radius: 100,
        spacing: 2,
        background: {
          pattern: "grid",
          texture: "grain",
          intensity: 150,
        },
      }),
    ).toMatchObject({
      radius: 48,
      spacing: 1.3,
      background: { pattern: "grid", texture: "grain", intensity: 100 },
    });
  });
});
