import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseTrueTypeFont } from "../_engine/fontMetadata";
import { ENGINE_FONT_FAMILIES } from "../_engine/fonts";
import {
  estimateTypographyTextWidth,
  estimateTypographyWrappedLines,
  getTypographyFamily,
  REQUIRED_PT_BR_CHARACTERS,
  resolveTypographyFamily,
  TYPOGRAPHY_CATALOG,
  TYPOGRAPHY_FAMILY_IDS,
} from "./typography";

const FONT_DIR = resolve(
  process.cwd(),
  "src/modules/posts/templates/assets/fonts",
);

describe("catálogo tipográfico do sistema de estilo", () => {
  it("cobre exatamente as dez famílias empacotadas pelo motor", () => {
    expect([...TYPOGRAPHY_FAMILY_IDS].sort()).toEqual([...ENGINE_FONT_FAMILIES].sort());
    expect(TYPOGRAPHY_FAMILY_IDS).toHaveLength(10);
  });

  it("mantém arquivo, peso e licença OFL ao lado de cada família", () => {
    for (const family of Object.values(TYPOGRAPHY_CATALOG)) {
      expect(family.license.spdx).toBe("OFL-1.1");
      const licensePath = join(FONT_DIR, family.license.file);
      expect(existsSync(licensePath), licensePath).toBe(true);
      const license = readFileSync(licensePath, "utf8");
      expect(license).toContain("SIL OPEN FONT LICENSE Version 1.1");
      expect(family.faces.length).toBeGreaterThan(0);
      for (const face of family.faces) {
        const fontPath = join(FONT_DIR, face.file);
        expect(existsSync(fontPath), fontPath).toBe(true);
      }
    }
  });

  it("confere cobertura pt-BR real no cmap de todos os pesos", () => {
    for (const family of Object.values(TYPOGRAPHY_CATALOG)) {
      for (const face of family.faces) {
        const metadata = parseTrueTypeFont(readFileSync(join(FONT_DIR, face.file)));
        for (const character of REQUIRED_PT_BR_CHARACTERS) {
          expect(
            metadata.codepoints.has(character.codePointAt(0)!),
            `${face.file} sem glifo para ${character}`,
          ).toBe(true);
        }
      }
    }
  });

  it("mantém as métricas do catálogo dentro das métricas reais", () => {
    for (const family of Object.values(TYPOGRAPHY_CATALOG)) {
      for (const face of family.faces) {
        const metadata = parseTrueTypeFont(readFileSync(join(FONT_DIR, face.file)));
        const { metrics } = metadata;
        const upm = metrics.unitsPerEm;
        expect(metrics.ascender / upm).toBeCloseTo(family.metrics.ascender, 2);
        expect(metrics.descender / upm).toBeCloseTo(family.metrics.descender, 2);
        expect(metrics.lineGap / upm).toBeCloseTo(family.metrics.lineGap, 2);
        expect((metrics.ascender - metrics.descender + metrics.lineGap) / upm).toBeCloseTo(
          family.metrics.lineHeight,
          2,
        );
        if (metrics.capHeight !== null) {
          expect(metrics.capHeight / upm).toBeLessThanOrEqual(
            family.metrics.capHeight + 0.002,
          );
        }
        if (metrics.xHeight !== null) {
          expect(metrics.xHeight / upm).toBeLessThanOrEqual(
            family.metrics.xHeight + 0.002,
          );
        }
        expect(metrics.averageCharWidth / upm).toBeLessThanOrEqual(
          family.metrics.averageCharWidth + 0.002,
        );
      }
    }
  });

  it("resolve fallback apenas entre fontes empacotadas", () => {
    for (const family of Object.values(TYPOGRAPHY_CATALOG)) {
      const resolved = resolveTypographyFamily(family.id);
      expect(resolved.family.id).toBe(family.id);
      expect(resolved.fallbackUsed).toBe(false);
      for (const fallback of family.fallback) {
        expect(getTypographyFamily(fallback), fallback).toBeDefined();
        expect(ENGINE_FONT_FAMILIES, fallback).toContain(fallback);
      }
    }
  });

  it("estimar largura e linhas de forma determinística e conservadora", () => {
    const text = "Agendamento com avaliação";
    const width = estimateTypographyTextWidth(text, "Inter", 40);
    expect(width).toBe(estimateTypographyTextWidth(text, "Inter", 40));
    expect(width).toBeGreaterThan(0);
    expect(
      estimateTypographyWrappedLines(text, "Inter", 40, width),
    ).toBeGreaterThanOrEqual(1);
    expect(
      estimateTypographyWrappedLines(text, "Inter", 40, width),
    ).toBeGreaterThan(
      estimateTypographyWrappedLines(text, "Inter", 40, width * 2),
    );
  });
});
