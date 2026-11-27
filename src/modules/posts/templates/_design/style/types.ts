/**
 * Tokens do sistema de estilo rico.
 *
 * Este módulo define o vocabulary; a extensão pública de `designOverrides`
 * acontece em etapa posterior, com Zod + validação HTTP/OpenAPI. A ausência
 * do objeto `style` continua significando o caminho legado.
 */
import type { StylePaletteMode } from "./paletteCatalog";
import {
  STYLE_PATTERNS,
  STYLE_TEXTURES,
  type StylePattern,
  type StyleTexture,
} from "./procedural";

export const STYLE_FRAMES = ["none", "line", "double", "corners"] as const;
export const STYLE_BADGES = ["pill", "rect", "circle", "ribbon"] as const;
export const STYLE_TEXT_EFFECTS = ["none", "shadow", "soft-shadow", "outline"] as const;

export type StyleFrame = (typeof STYLE_FRAMES)[number];
export type StyleBadge = (typeof STYLE_BADGES)[number];
export type StyleTextEffect = (typeof STYLE_TEXT_EFFECTS)[number];

export type RichStyle = {
  palette: StylePaletteMode;
  background: {
    pattern: StylePattern;
    texture: StyleTexture;
    intensity: number;
  };
  frame: StyleFrame;
  badge: StyleBadge;
  textEffect: StyleTextEffect;
  radius: number;
  spacing: number;
};

export const DEFAULT_RICH_STYLE: RichStyle = {
  palette: "light",
  background: {
    pattern: "none",
    texture: "none",
    intensity: 0,
  },
  frame: "none",
  badge: "pill",
  textEffect: "none",
  radius: 18,
  spacing: 1,
};

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export type RichStyleInput = {
  palette?: StylePaletteMode;
  background?: Partial<RichStyle["background"]>;
  frame?: StyleFrame;
  badge?: StyleBadge;
  textEffect?: StyleTextEffect;
  radius?: number;
  spacing?: number;
};

export function normalizeRichStyle(style?: RichStyleInput | null): RichStyle {
  if (!style) return { ...DEFAULT_RICH_STYLE, background: { ...DEFAULT_RICH_STYLE.background } };
  const background = style.background ?? DEFAULT_RICH_STYLE.background;
  const pattern = background.pattern;
  const texture = background.texture;
  const frame = style.frame;
  const badge = style.badge;
  const textEffect = style.textEffect;
  const radius = style.radius;
  const spacing = style.spacing;
  return {
    palette: style.palette ?? DEFAULT_RICH_STYLE.palette,
    background: {
      pattern:
        pattern !== undefined && STYLE_PATTERNS.includes(pattern)
          ? pattern
          : DEFAULT_RICH_STYLE.background.pattern,
      texture:
        texture !== undefined && STYLE_TEXTURES.includes(texture)
          ? texture
          : DEFAULT_RICH_STYLE.background.texture,
      intensity: clamp(
        Number.isFinite(background.intensity) ? background.intensity! : 0,
        0,
        100,
      ),
    },
    frame:
      frame !== undefined && STYLE_FRAMES.includes(frame)
        ? frame
        : DEFAULT_RICH_STYLE.frame,
    badge:
      badge !== undefined && STYLE_BADGES.includes(badge)
        ? badge
        : DEFAULT_RICH_STYLE.badge,
    textEffect:
      textEffect !== undefined && STYLE_TEXT_EFFECTS.includes(textEffect)
        ? textEffect
        : DEFAULT_RICH_STYLE.textEffect,
    radius: clamp(
      Number.isFinite(radius) ? radius! : DEFAULT_RICH_STYLE.radius,
      0,
      48,
    ),
    spacing: clamp(
      Number.isFinite(spacing) ? spacing! : DEFAULT_RICH_STYLE.spacing,
      0.8,
      1.3,
    ),
  };
}
