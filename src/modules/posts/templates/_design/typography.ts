/**
 * Catálogo tipográfico do sistema de estilo rico.
 *
 * As dez famílias são estáticas, locais e licenciadas sob OFL. Este catálogo
 * centraliza arquivo, peso, fallback e métricas conservadoras por família.
 * Ele é aditivo: os pares legados em `fontPairs.ts` continuam sendo a fonte
 * de seleção do Design v3 legado e não são reclassificados.
 */
import { ENGINE_FONT_FAMILIES } from "../_engine/fonts";

export type TypographyLicense = {
  spdx: "OFL-1.1";
  file: string;
};

export type TypographyMetrics = {
  /** Ascendente em fração de em. */
  ascender: number;
  /** Descendente em fração de em (valor negativo). */
  descender: number;
  lineGap: number;
  capHeight: number;
  xHeight: number;
  /** Largura média conservada entre os pesos disponíveis. */
  averageCharWidth: number;
  /** `(ascender - descender + lineGap)`, em fração de em. */
  lineHeight: number;
};

export type TypographyFace = {
  weight: number;
  file: string;
};

export type TypographyFamilyDefinition = {
  id: string;
  label: string;
  faces: TypographyFace[];
  license: TypographyLicense;
  /** Fallbacks empacotados; a cadeia nunca termina em fonte do sistema. */
  fallback: string[];
  metrics: TypographyMetrics;
  /** Silentosa, mas o sanitizador remove CJK/emoji antes do render. */
  script?: boolean;
};

export const TYPOGRAPHY_CATALOG = {
  Montserrat: {
    id: "Montserrat",
    label: "Montserrat",
    faces: [
      { weight: 800, file: "Montserrat-ExtraBold.ttf" },
      { weight: 900, file: "Montserrat-Black.ttf" },
    ],
    license: { spdx: "OFL-1.1", file: "Montserrat-OFL.txt" },
    fallback: ["Inter"],
    metrics: {
      ascender: 0.968,
      descender: -0.251,
      lineGap: 0,
      capHeight: 0.7,
      xHeight: 0.547,
      averageCharWidth: 0.684,
      lineHeight: 1.219,
    },
  },
  Inter: {
    id: "Inter",
    label: "Inter",
    faces: [
      { weight: 400, file: "Inter-Regular.ttf" },
      { weight: 500, file: "Inter-Medium.ttf" },
      { weight: 700, file: "Inter-Bold.ttf" },
    ],
    license: { spdx: "OFL-1.1", file: "Inter-OFL.txt" },
    fallback: ["Montserrat"],
    metrics: {
      ascender: 0.969,
      descender: -0.241,
      lineGap: 0,
      capHeight: 0.728,
      xHeight: 0.546,
      averageCharWidth: 0.662,
      lineHeight: 1.21,
    },
  },
  "Playfair Display": {
    id: "Playfair Display",
    label: "Playfair Display",
    faces: [
      { weight: 400, file: "PlayfairDisplay-Regular.ttf" },
      { weight: 700, file: "PlayfairDisplay-Bold.ttf" },
    ],
    license: { spdx: "OFL-1.1", file: "PlayfairDisplay-OFL.txt" },
    fallback: ["Poppins", "Inter"],
    metrics: {
      ascender: 1.082,
      descender: -0.251,
      lineGap: 0,
      capHeight: 0.708,
      xHeight: 0.514,
      averageCharWidth: 0.55,
      lineHeight: 1.333,
    },
  },
  "DM Serif Display": {
    id: "DM Serif Display",
    label: "DM Serif Display",
    faces: [{ weight: 400, file: "DMSerifDisplay-Regular.ttf" }],
    license: { spdx: "OFL-1.1", file: "DMSerifDisplay-OFL.txt" },
    fallback: ["Playfair Display", "Poppins", "Inter"],
    metrics: {
      ascender: 1.036,
      descender: -0.335,
      lineGap: 0,
      capHeight: 0.66,
      xHeight: 0.481,
      averageCharWidth: 0.561,
      lineHeight: 1.371,
    },
  },
  Poppins: {
    id: "Poppins",
    label: "Poppins",
    faces: [
      { weight: 400, file: "Poppins-Regular.ttf" },
      { weight: 600, file: "Poppins-SemiBold.ttf" },
      { weight: 700, file: "Poppins-Bold.ttf" },
    ],
    license: { spdx: "OFL-1.1", file: "Poppins-OFL.txt" },
    fallback: ["Inter"],
    metrics: {
      ascender: 1.05,
      descender: -0.35,
      lineGap: 0.1,
      capHeight: 0.705,
      xHeight: 0.558,
      averageCharWidth: 0.873,
      lineHeight: 1.5,
    },
  },
  "Bebas Neue": {
    id: "Bebas Neue",
    label: "Bebas Neue",
    faces: [{ weight: 400, file: "BebasNeue-Regular.ttf" }],
    license: { spdx: "OFL-1.1", file: "BebasNeue-OFL.txt" },
    fallback: ["Oswald", "Inter"],
    metrics: {
      ascender: 0.9,
      descender: -0.3,
      lineGap: 0,
      capHeight: 0.7,
      xHeight: 0.7,
      averageCharWidth: 0.387,
      lineHeight: 1.2,
    },
  },
  Oswald: {
    id: "Oswald",
    label: "Oswald",
    faces: [
      { weight: 400, file: "Oswald-Regular.ttf" },
      { weight: 600, file: "Oswald-SemiBold.ttf" },
      { weight: 700, file: "Oswald-Bold.ttf" },
    ],
    license: { spdx: "OFL-1.1", file: "Oswald-OFL.txt" },
    fallback: ["Inter"],
    metrics: {
      ascender: 1.193,
      descender: -0.289,
      lineGap: 0,
      capHeight: 0.81,
      xHeight: 0.578,
      averageCharWidth: 0.474,
      lineHeight: 1.482,
    },
  },
  Caveat: {
    id: "Caveat",
    label: "Caveat",
    faces: [
      { weight: 400, file: "Caveat-Regular.ttf" },
      { weight: 700, file: "Caveat-Bold.ttf" },
    ],
    license: { spdx: "OFL-1.1", file: "Caveat-OFL.txt" },
    fallback: ["Poppins", "Inter"],
    metrics: {
      ascender: 0.96,
      descender: -0.3,
      lineGap: 0,
      capHeight: 0.61,
      xHeight: 0.4,
      averageCharWidth: 0.43,
      lineHeight: 1.26,
    },
    script: true,
  },
  Anton: {
    id: "Anton",
    label: "Anton",
    faces: [{ weight: 400, file: "Anton-Regular.ttf" }],
    license: { spdx: "OFL-1.1", file: "Anton-OFL.txt" },
    fallback: ["Montserrat", "Inter"],
    metrics: {
      ascender: 1.177,
      descender: -0.329,
      lineGap: 0,
      capHeight: 0.86,
      xHeight: 0.733,
      averageCharWidth: 0.458,
      lineHeight: 1.506,
    },
  },
  "Barlow Condensed": {
    id: "Barlow Condensed",
    label: "Barlow Condensed",
    faces: [
      { weight: 400, file: "BarlowCondensed-Regular.ttf" },
      { weight: 600, file: "BarlowCondensed-SemiBold.ttf" },
      { weight: 700, file: "BarlowCondensed-Bold.ttf" },
    ],
    license: { spdx: "OFL-1.1", file: "BarlowCondensed-OFL.txt" },
    fallback: ["Inter"],
    metrics: {
      ascender: 1,
      descender: -0.2,
      lineGap: 0,
      capHeight: 0.7,
      xHeight: 0.514,
      averageCharWidth: 0.428,
      lineHeight: 1.2,
    },
  },
} as const satisfies Record<string, TypographyFamilyDefinition>;

export type TypographyFamilyId = keyof typeof TYPOGRAPHY_CATALOG;

export const TYPOGRAPHY_FAMILY_IDS = Object.keys(TYPOGRAPHY_CATALOG) as TypographyFamilyId[];

/** Sequência mínima para validar cobertura pt-BR em todos os pesos. */
export const REQUIRED_PT_BR_CHARACTERS =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789áàâãéêíóôõúüçÁÀÂÃÉÊÍÓÔÕÚÜÇºª–—…“”‘’€@%+=?/";

export function getTypographyFamily(id: string): TypographyFamilyDefinition | undefined {
  return (TYPOGRAPHY_CATALOG as Record<string, TypographyFamilyDefinition>)[id];
}

/** Resolve uma família empacotada e qualquer fallback empacotado. */
export function resolveTypographyFamily(id: string): {
  family: TypographyFamilyDefinition;
  fallbackUsed: boolean;
} {
  const visited = new Set<string>();
  const queue = [id];
  while (queue.length) {
    const candidate = queue.shift();
    if (!candidate || visited.has(candidate)) continue;
    visited.add(candidate);
    const family = getTypographyFamily(candidate);
    if (!family) continue;
    if (ENGINE_FONT_FAMILIES.includes(candidate)) {
      return { family, fallbackUsed: candidate !== id };
    }
    queue.push(...family.fallback);
  }
  throw new Error(`Nenhuma fonte empacotada disponível para "${id}"`);
}

const AVERAGE_REFERENCE = 0.52;

function relativeCharacterWidth(character: string): number {
  if (/\s/u.test(character)) return 0.28;
  if (/[iIl1.,:;'`|!]/u.test(character)) return 0.28;
  if (/[MW@%&]/u.test(character)) return 0.9;
  if (/[A-ZÀ-ÖØ-Þ]/u.test(character)) return 0.68;
  if (/[0-9]/u.test(character)) return 0.56;
  return 0.52;
}

/** Largura estimada, conservadora, em pixels. */
export function estimateTypographyTextWidth(
  text: string,
  familyId: string,
  fontSize: number,
): number {
  const family = getTypographyFamily(familyId);
  const scale = family
    ? family.metrics.averageCharWidth / AVERAGE_REFERENCE
    : 1;
  const width = Array.from(text).reduce(
    (sum, character) => sum + relativeCharacterWidth(character),
    0,
  );
  return Math.ceil(width * scale * Math.max(0, fontSize));
}

/** Linhas estimadas por palavra, usando as métricas da família. */
export function estimateTypographyWrappedLines(
  text: string,
  familyId: string,
  fontSize: number,
  maxWidth: number,
): number {
  const words = text.trim().split(/\s+/u).filter(Boolean);
  if (!words.length) return 0;
  const width = Math.max(1, maxWidth);
  let lines = 1;
  let current = 0;
  for (const word of words) {
    const wordWidth = estimateTypographyTextWidth(word, familyId, fontSize);
    const spaceWidth = estimateTypographyTextWidth(" ", familyId, fontSize);
    const next = current === 0 ? wordWidth : current + spaceWidth + wordWidth;
    if (current > 0 && next > width) {
      lines += 1;
      current = wordWidth;
    } else {
      current = next;
    }
  }
  return lines;
}
