/**
 * Gerador determinístico de paletas por harmonia cromática.
 *
 * A semente define o matiz; a harmonia escolhe o matiz de destaque e o modo
 * escolhe o nível de fundo. Todas as cores de texto passam por WCAG AA contra
 * fundo e painel. O gerador não altera nenhuma paleta legada.
 */
import { accentInkFor, contrastRatio } from "../../_engine/tokens";

export const HARMONY_KEYS = [
  "monochromatic",
  "analogous",
  "complementary",
  "split-complementary",
  "triadic",
] as const;
export type HarmonyKey = (typeof HARMONY_KEYS)[number];

export const HARMONY_TONES = ["light", "dark", "vibrant"] as const;
export type HarmonyTone = (typeof HARMONY_TONES)[number];

export type HarmonyPalette = {
  seed: string;
  harmony: HarmonyKey;
  tone: HarmonyTone;
  bg: string;
  panel: string;
  accent: string;
  accentInk: string;
  text: string;
  muted: string;
  /** Harmonias derivadas, expostas para preview e testes determinísticos. */
  harmonyColors: string[];
  minimumContrast: number;
};

type Rgb = { r: number; g: number; b: number };
type Hsl = { h: number; s: number; l: number };

const HEX_PATTERN = /^#[0-9A-Fa-f]{6}$/;

function parseHex(hex: string): Rgb {
  if (!HEX_PATTERN.test(hex)) throw new Error(`Cor inválida: "${hex}"`);
  return {
    r: Number.parseInt(hex.slice(1, 3), 16),
    g: Number.parseInt(hex.slice(3, 5), 16),
    b: Number.parseInt(hex.slice(5, 7), 16),
  };
}

function toHex({ r, g, b }: Rgb): string {
  const channel = (value: number): string =>
    Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, "0");
  return `#${channel(r)}${channel(g)}${channel(b)}`.toUpperCase();
}

function rgbToHsl({ r, g, b }: Rgb): Hsl {
  const red = r / 255;
  const green = g / 255;
  const blue = b / 255;
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const lightness = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l: lightness };

  const delta = max - min;
  const saturation = lightness > 0.5 ? delta / (2 - max - min) : delta / (max + min);
  let hue: number;
  if (max === red) hue = ((green - blue) / delta) % 6;
  else if (max === green) hue = (blue - red) / delta + 2;
  else hue = (red - green) / delta + 4;
  hue *= 60;
  if (hue < 0) hue += 360;
  return { h: hue, s: saturation, l: lightness };
}

function hslToRgb({ h, s, l }: Hsl): Rgb {
  const hue = ((h % 360) + 360) % 360;
  const saturation = Math.max(0, Math.min(1, s));
  const lightness = Math.max(0, Math.min(1, l));
  if (saturation === 0) {
    const value = lightness * 255;
    return { r: value, g: value, b: value };
  }
  const q = lightness < 0.5 ? lightness * (1 + saturation) : lightness + saturation - lightness * saturation;
  const p = 2 * lightness - q;
  const channel = (offset: number): number => {
    let value = offset;
    if (value < 0) value += 1;
    if (value > 1) value -= 1;
    if (value < 1 / 6) return p + (q - p) * 6 * value;
    if (value < 1 / 2) return q;
    if (value < 2 / 3) return p + (q - p) * (2 / 3 - value) * 6;
    return p;
  };
  const offset = hue / 360;
  return {
    r: channel(offset + 1 / 3) * 255,
    g: channel(offset) * 255,
    b: channel(offset - 1 / 3) * 255,
  };
}

function hslHex(h: number, s: number, l: number): string {
  return toHex(hslToRgb({ h, s, l }));
}

function harmonyHues(baseHue: number, harmony: HarmonyKey): number[] {
  switch (harmony) {
    case "monochromatic":
      return [baseHue];
    case "analogous":
      return [baseHue, baseHue + 30, baseHue - 30];
    case "complementary":
      return [baseHue, baseHue + 180];
    case "split-complementary":
      return [baseHue, baseHue + 150, baseHue + 210];
    case "triadic":
      return [baseHue, baseHue + 120, baseHue + 240];
  }
}

function minimumContrast(color: string, backgrounds: string[]): number {
  return Math.min(...backgrounds.map((background) => contrastRatio(color, background)));
}

/**
 * Ajusta a luminosidade em passos de 1% até atingir AA. A pontuação prefere
 * a luminosidade original, mas nunca escolhe uma cor abaixo de 4,5:1.
 */
function ensureContrast(
  hue: number,
  saturation: number,
  preferredLightness: number,
  backgrounds: string[],
): string {
  let best: { color: string; score: number; ratio: number } | undefined;
  for (let step = 0; step <= 100; step += 1) {
    const lightness = step / 100;
    const color = hslHex(hue, saturation, lightness);
    const ratio = minimumContrast(color, backgrounds);
    const score = Math.abs(lightness - preferredLightness) - (ratio >= 4.5 ? 0.25 : 0);
    if (!best || score < best.score) best = { color, score, ratio };
    if (ratio >= 4.5 && Math.abs(lightness - preferredLightness) <= 0.01) {
      return color;
    }
  }
  if (best && best.ratio >= 4.5) return best.color;

  const black = "#000000";
  const white = "#FFFFFF";
  return contrastRatio(black, backgrounds[0]!) >= contrastRatio(white, backgrounds[0]!)
    ? black
    : white;
}

export function generateHarmonyPalette(
  seed: string,
  harmony: HarmonyKey,
  tone: HarmonyTone,
): HarmonyPalette {
  const normalizedSeed = toHex(parseHex(seed));
  const seedHsl = rgbToHsl(parseHex(normalizedSeed));
  const hues = harmonyHues(seedHsl.h, harmony);

  const background =
    tone === "light"
      ? { h: seedHsl.h, s: 0.16, l: 0.94 }
      : tone === "dark"
        ? { h: seedHsl.h, s: 0.28, l: 0.09 }
        : { h: seedHsl.h, s: 0.52, l: 0.11 };
  const panel =
    tone === "light"
      ? { h: seedHsl.h, s: 0.12, l: 0.985 }
      : tone === "dark"
        ? { h: seedHsl.h, s: 0.24, l: 0.14 }
        : { h: seedHsl.h, s: 0.46, l: 0.17 };

  const bg = hslHex(background.h, background.s, background.l);
  const panelColor = hslHex(panel.h, panel.s, panel.l);
  const backgrounds = [bg, panelColor];
  const accentHue = hues[1] ?? hues[0]!;

  const accent = ensureContrast(
    accentHue,
    tone === "vibrant" ? 0.78 : 0.68,
    tone === "light" ? 0.34 : 0.67,
    backgrounds,
  );
  const text = ensureContrast(
    seedHsl.h,
    tone === "light" ? 0.16 : 0.12,
    tone === "light" ? 0.13 : 0.96,
    backgrounds,
  );
  const muted = ensureContrast(
    seedHsl.h,
    tone === "light" ? 0.18 : 0.2,
    tone === "light" ? 0.36 : 0.7,
    backgrounds,
  );

  const harmonyColors = hues.map((hue) =>
    hslHex(hue, tone === "vibrant" ? 0.74 : 0.64, tone === "light" ? 0.38 : 0.66),
  );
  const ratios = [accent, text, muted].map((color) => minimumContrast(color, backgrounds));

  return {
    seed: normalizedSeed,
    harmony,
    tone,
    bg,
    panel: panelColor,
    accent,
    accentInk: accentInkFor(accent),
    text,
    muted,
    harmonyColors,
    minimumContrast: Math.min(...ratios),
  };
}
