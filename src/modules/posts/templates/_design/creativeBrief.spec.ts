import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { SEGMENT_CONFIGS } from "@/shared/segments";
import { FONT_PAIRS } from "./fontPairs";
import { ICON_NAMES } from "./primitives/icons";

const BRIEF_PATH = resolve(process.cwd(), "docs/POST_DESIGN_CREATIVE_BRIEF.md");
const brief = readFileSync(BRIEF_PATH, "utf8");

const HEALTH_SEGMENTS = ["PHYSIOTHERAPY", "NUTRITION", "PSYCHOTHERAPY"] as const;
const COMPOSITIONS = ["Grade modular", "Ticket de serviços", "Spotlight circular", "Faixa editorial"] as const;

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((offset) => parseInt(hex.slice(offset, offset + 2), 16) / 255);
  const linear = channels.map((channel) =>
    channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

function contrastRatio(foreground: string, background: string): number {
  const lighter = Math.max(luminance(foreground), luminance(background));
  const darker = Math.min(luminance(foreground), luminance(background));
  return (lighter + 0.05) / (darker + 0.05);
}

function sectionFor(segment: string): string {
  const heading = new RegExp(`^### 4\\.\\d+ \`${segment}\`[^\\n]*$`, "m");
  const match = heading.exec(brief);
  expect(match, `seção ausente para ${segment}`).not.toBeNull();

  const start = match?.index ?? 0;
  const rest = brief.slice(start + (match?.[0].length ?? 0));
  const next = rest.search(/^### |^## /m);
  return rest.slice(0, next < 0 ? rest.length : next);
}

describe("briefing criativo do Design v3", () => {
  it("cobre exatamente os 23 segmentos reais", () => {
    const headings = [...brief.matchAll(/^### 4\.\d+ `([A-Z_]+)`/gm)].map((match) => match[1]);
    expect([...headings].sort()).toEqual([...Object.keys(SEGMENT_CONFIGS)].sort());
    expect(headings).toHaveLength(23);
  });

  it("declara três paletas por segmento com contraste AA e métricas corretas", () => {
    const palettePattern =
      /^ {2}- (clara|escura|vibrante) —[^\n]*`(#[0-9A-Fa-f]{6})` \/ `(#[0-9A-Fa-f]{6})` \/ `(#[0-9A-Fa-f]{6})` \/ `(#[0-9A-Fa-f]{6})` \(([0-9]+),([0-9]+):1\)[;.]?$/gm;

    for (const segment of Object.keys(SEGMENT_CONFIGS)) {
      const section = sectionFor(segment);
      const palettes = [...section.matchAll(palettePattern)];
      expect(palettes, `paletas de ${segment}`).toHaveLength(3);
      expect(palettes.map((match) => match[1])).toEqual(["clara", "escura", "vibrante"]);

      for (const palette of palettes) {
        const bg = palette[2];
        const foregrounds = [palette[3], palette[4], palette[5]];
        const actualMinimum = Math.min(...foregrounds.map((color) => contrastRatio(color, bg)));
        const statedMinimum = Number(`${palette[6]}.${palette[7]}`);
        expect(actualMinimum, `contraste de ${segment}/${palette[1]}`).toBeGreaterThanOrEqual(4.5);
        expect(actualMinimum, `métrica de ${segment}/${palette[1]}`).toBeCloseTo(statedMinimum, 2);
      }
    }

    expect([...brief.matchAll(palettePattern)]).toHaveLength(69);
  });

  it("usa somente pares tipográficos e ícones Lucide disponíveis", () => {
    const fontPairKeys = new Set(Object.keys(FONT_PAIRS));
    const iconNames = new Set<string>(ICON_NAMES);

    for (const segment of Object.keys(SEGMENT_CONFIGS)) {
      const section = sectionFor(segment);
      const fontLine = /^- \*\*Fontes:\*\* (.+)$/m.exec(section);
      expect(fontLine, `fontes ausentes para ${segment}`).not.toBeNull();
      const pairs = [...(fontLine?.[1] ?? "").matchAll(/`([^`]+)`/g)].map((match) => match[1]);
      expect(pairs.length, `pares ausentes para ${segment}`).toBeGreaterThanOrEqual(2);
      for (const pair of pairs) expect(fontPairKeys.has(pair), `par ${pair} em ${segment}`).toBe(true);

      const iconLine = /^- \*\*Ícones:\*\* (.+)$/m.exec(section);
      expect(iconLine, `ícones ausentes para ${segment}`).not.toBeNull();
      const icons = [...(iconLine?.[1] ?? "").matchAll(/`([^`]+)`/g)].map((match) => match[1]);
      expect(icons.length, `ícones ausentes para ${segment}`).toBeGreaterThanOrEqual(4);
      for (const icon of icons) expect(iconNames.has(icon), `ícone ${icon} em ${segment}`).toBe(true);
    }
  });

  it("descreve as três composições recomendadas por segmento", () => {
    for (const segment of Object.keys(SEGMENT_CONFIGS)) {
      const section = sectionFor(segment);
      const compositionLine = /^- \*\*Composições:\*\* (.+)$/m.exec(section);
      expect(compositionLine, `composições ausentes para ${segment}`).not.toBeNull();
      const recommended = COMPOSITIONS.filter((composition) => compositionLine?.[1].includes(composition));
      expect(recommended, `composições recomendadas em ${segment}`).toHaveLength(3);
    }
  });

  it("torna explícitas as proibições de saúde regulada e de advocacia", () => {
    expect(brief).toContain("antes/depois é proibido");
    expect(brief).toContain("diagnóstico");
    expect(brief).toContain("cura");
    expect(brief).toContain("medicação");
    expect(brief).toContain("advertisingRestricted: true");
    expect(brief).toContain("`ticket-servicos`, por ser promocional");

    for (const segment of HEALTH_SEGMENTS) {
      const section = sectionFor(segment);
      expect(section, segment).toContain("saúde regulada");
      expect(section, segment).toContain("complianceNote");
      expect(section.toLowerCase(), segment).toContain("antes/depois");
    }

    const lawSection = sectionFor("LAW_FIRM");
    expect(lawSection).toContain("advertisingRestricted: true");
    expect(lawSection).toContain("sem preço");
    expect(lawSection).toContain("Antes/depois é proibido");
  });

  it("preserva o contrato aditivo e o lote A fechado", () => {
    expect(brief).not.toContain("painelestreito");
    expect(brief).toContain("ausência de `style` preserva byte a byte o caminho legado");
    expect(brief).toContain("não existe `layers`");
    expect(brief).toContain("`grade-modular`");
    expect(brief).toContain("`ticket-servicos`");
    expect(brief).toContain("`spotlight-circulo`");
    expect(brief).toContain("`ribbon-editorial`");
    expect(brief).toContain("nenhuma família declara `before-after` no lote A");
  });
});
