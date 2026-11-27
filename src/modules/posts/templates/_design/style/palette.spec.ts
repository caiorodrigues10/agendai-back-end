import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { contrastRatio } from "../../_engine/tokens";
import { DESIGN_SEGMENTS, type DesignSegment } from "../spec";
import {
  generateHarmonyPalette,
  HARMONY_KEYS,
  HARMONY_TONES,
} from "./harmonyPalette";
import {
  getStylePalette,
  STYLE_PALETTE_CATALOG,
  STYLE_PALETTE_MODES,
} from "./paletteCatalog";

const brief = readFileSync(
  resolve(process.cwd(), "docs/POST_DESIGN_CREATIVE_BRIEF.md"),
  "utf8",
);

function briefPalettes(segment: DesignSegment): Array<{
  mode: "light" | "dark" | "vibrant";
  label: string;
  bg: string;
  accent: string;
  text: string;
  muted: string;
}> {
  const heading = new RegExp(`^### 4\\.\\d+ \`${segment}\`[^\\n]*$`, "m");
  const match = heading.exec(brief);
  expect(match, segment).not.toBeNull();
  const rest = brief.slice((match?.index ?? 0) + (match?.[0].length ?? 0));
  const next = rest.search(/^### |^## /m);
  const section = rest.slice(0, next < 0 ? rest.length : next);
  return [...section.matchAll(
    /^ {2}- (clara|escura|vibrante) — ([^:]+): `(#[0-9A-Fa-f]{6})` \/ `(#[0-9A-Fa-f]{6})` \/ `(#[0-9A-Fa-f]{6})` \/ `(#[0-9A-Fa-f]{6})`/gm,
  )].map((entry) => ({
    mode:
      entry[1] === "clara" ? "light" : entry[1] === "escura" ? "dark" : "vibrant",
    label: entry[2]!.trim(),
    bg: entry[3]!,
    accent: entry[4]!,
    text: entry[5]!,
    muted: entry[6]!,
  }));
}

describe("catálogo de paletas do estilo rico", () => {
  it("cobre 23 segmentos × 3 modos sem alterar as peles legadas", () => {
    expect(Object.keys(STYLE_PALETTE_CATALOG)).toHaveLength(23);
    for (const segment of DESIGN_SEGMENTS) {
      expect(Object.keys(STYLE_PALETTE_CATALOG[segment])).toEqual(STYLE_PALETTE_MODES);
    }
    expect(STYLE_PALETTE_CATALOG.BARBERSHOP.light.id).toBe("style-light");
    expect(STYLE_PALETTE_CATALOG.BARBERSHOP.dark.id).toBe("style-dark");
    expect(STYLE_PALETTE_CATALOG.BARBERSHOP.vibrant.id).toBe("style-vibrant");
  });

  it("mantém as 69 paletas do briefing byte a byte nos tokens de cor", () => {
    for (const segment of DESIGN_SEGMENTS) {
      const documented = briefPalettes(segment);
      expect(documented, segment).toHaveLength(3);
      for (const mode of STYLE_PALETTE_MODES) {
        const palette = getStylePalette(segment, mode);
        const source = documented.find((entry) => entry.mode === mode);
        expect(source, `${segment}/${mode}`).toBeDefined();
        expect(palette.label, `${segment}/${mode}`).toBe(source?.label);
        expect(palette.bg, `${segment}/${mode}`).toBe(source?.bg);
        expect(palette.panel, `${segment}/${mode}`).toBe(source?.bg);
        expect(palette.accent, `${segment}/${mode}`).toBe(source?.accent);
        expect(palette.text, `${segment}/${mode}`).toBe(source?.text);
        expect(palette.muted, `${segment}/${mode}`).toBe(source?.muted);
      }
    }
  });

  it("garante contraste AA de acento, texto e secundário contra fundo/painel", () => {
    for (const segment of DESIGN_SEGMENTS) {
      for (const mode of STYLE_PALETTE_MODES) {
        const palette = getStylePalette(segment, mode);
        for (const foreground of [palette.accent, palette.text, palette.muted]) {
          expect(
            Math.min(
              contrastRatio(foreground, palette.bg),
              contrastRatio(foreground, palette.panel),
            ),
            `${segment}/${mode}/${foreground}`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });
});

describe("gerador de paleta por harmonia", () => {
  it("é determinístico para a mesma semente, harmonia e tom", () => {
    for (const harmony of HARMONY_KEYS) {
      for (const tone of HARMONY_TONES) {
        const first = generateHarmonyPalette("#8A5A2B", harmony, tone);
        const second = generateHarmonyPalette("#8A5A2B", harmony, tone);
        expect(second).toEqual(first);
      }
    }
  });

  it("mantém contraste AA em todas as combinações de harmonia e tom", () => {
    for (const seed of ["#8A5A2B", "#1F6F5C", "#7656A6", "#F0C94A"]) {
      for (const harmony of HARMONY_KEYS) {
        for (const tone of HARMONY_TONES) {
          const palette = generateHarmonyPalette(seed, harmony, tone);
          for (const foreground of [palette.accent, palette.text, palette.muted]) {
            expect(
              Math.min(
                contrastRatio(foreground, palette.bg),
                contrastRatio(foreground, palette.panel),
              ),
              `${seed}/${harmony}/${tone}/${foreground}`,
            ).toBeGreaterThanOrEqual(4.5);
          }
          expect(
            contrastRatio(palette.accentInk, palette.accent),
            `${seed}/${harmony}/${tone}/accentInk`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it("deriva as cores de harmonia a partir do matiz da semente", () => {
    const complementary = generateHarmonyPalette("#8A5A2B", "complementary", "dark");
    const analogous = generateHarmonyPalette("#8A5A2B", "analogous", "dark");
    expect(complementary.harmonyColors).toHaveLength(2);
    expect(analogous.harmonyColors).toHaveLength(3);
    expect(complementary.harmonyColors[0]).not.toBe(complementary.harmonyColors[1]);
    expect(complementary.accent).not.toBe(analogous.accent);
  });
});
