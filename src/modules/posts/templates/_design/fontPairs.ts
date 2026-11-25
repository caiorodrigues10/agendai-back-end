/**
 * Pares tipográficos curados (6) sobre as 10 famílias OFL do motor.
 *
 * Cada par declara as famílias de título/corpo e o caso de texto: a Bebas
 * Neue só tem glifos de caixa-alta (sem minúsculas), então o motor aplica
 * `uppercase` automático quando ela é a família do título — nada de tofu.
 *
 * `nearestWeight()` resolve o peso pedido → a face estática mais próxima
 * disponível (satori recebe só TTF estáticos; não há eixo variável).
 */
import type { FontPairKey } from "./spec";

export type FontPair = {
  key: FontPairKey;
  heading: string;
  body: string;
  /** Família manuscrita para toques de destaque (Caveat). */
  script: string;
};

/** Pesos estáticos disponíveis por família (espelho de `_engine/fonts.ts`). */
export const FAMILY_WEIGHTS: Record<string, number[]> = {
  Montserrat: [800, 900],
  Inter: [400, 500, 700],
  "Playfair Display": [400, 700],
  "DM Serif Display": [400],
  Poppins: [400, 600, 700],
  "Bebas Neue": [400],
  Oswald: [400, 600, 700],
  Caveat: [400, 700],
  Anton: [400],
  "Barlow Condensed": [400, 600, 700],
};

export const FONT_PAIRS: Record<FontPairKey, FontPair> = {
  "montserrat-inter": { key: "montserrat-inter", heading: "Montserrat", body: "Inter", script: "Caveat" },
  "playfair-poppins": { key: "playfair-poppins", heading: "Playfair Display", body: "Poppins", script: "Caveat" },
  "bebas-oswald": { key: "bebas-oswald", heading: "Bebas Neue", body: "Oswald", script: "Caveat" },
  "dmserif-poppins": { key: "dmserif-poppins", heading: "DM Serif Display", body: "Poppins", script: "Caveat" },
  // ── Fase 2 ────────────────────────────────────────────────────────────────
  "anton-barlow": { key: "anton-barlow", heading: "Anton", body: "Barlow Condensed", script: "Caveat" },
  "playfair-barlow": { key: "playfair-barlow", heading: "Playfair Display", body: "Barlow Condensed", script: "Caveat" },
};

/** Peso estático mais próximo do pedido (nunca abaixo do mínimo disponível). */
export function nearestWeight(family: string, wanted: number): number {
  const weights = FAMILY_WEIGHTS[family] ?? [400];
  return weights.reduce((best, w) => (Math.abs(w - wanted) < Math.abs(best - wanted) ? w : best), weights[0]);
}

/** Família sem minúsculas → texto sempre em caixa-alta. */
export function textTransformFor(family: string): "uppercase" | "none" {
  return family === "Bebas Neue" ? "uppercase" : "none";
}
