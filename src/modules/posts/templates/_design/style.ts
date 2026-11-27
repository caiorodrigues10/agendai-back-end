/**
 * API pública do sistema de estilo rico.
 *
 * Os 69 perfis de paleta são uma camada **paralela** às três paletas legadas
 * de cada pele. Eles nunca renomeiam nem reclassificam `skin.palettes`; existem
 * apenas para a personalização aditiva por `designOverrides.style`.
 */
import type { DesignSegment, FontPairKey } from "./spec";
import {
  getStylePalette,
  STYLE_PALETTE_CATALOG,
  STYLE_PALETTE_MODES,
  type StylePalette,
  type StylePaletteMode,
} from "./style/paletteCatalog";

export {
  getStylePalette,
  STYLE_PALETTE_CATALOG,
  STYLE_PALETTE_MODES,
  type StylePalette,
  type StylePaletteMode,
};

/** Alias semântico usado pelo resolve e pelo catálogo. */
export const SEGMENT_STYLE_PALETTES = STYLE_PALETTE_CATALOG;

/** Dois pares tipográficos recomendados por segmento. */
export const SEGMENT_RECOMMENDED_FONT_PAIRS: Record<
  DesignSegment,
  readonly [FontPairKey, FontPairKey]
> = {
  BARBERSHOP: ["montserrat-inter", "anton-barlow"],
  HAIR_SALON: ["playfair-poppins", "playfair-barlow"],
  BEAUTY_STUDIO: ["dmserif-poppins", "playfair-poppins"],
  NAIL_STUDIO: ["montserrat-inter", "playfair-poppins"],
  LASH_BROW_STUDIO: ["playfair-poppins", "dmserif-poppins"],
  AESTHETICS: ["montserrat-inter", "playfair-barlow"],
  SPA: ["dmserif-poppins", "playfair-poppins"],
  PETSHOP: ["montserrat-inter", "anton-barlow"],
  MAKEUP_STUDIO: ["playfair-poppins", "dmserif-poppins"],
  PHYSIOTHERAPY: ["montserrat-inter", "anton-barlow"],
  NUTRITION: ["montserrat-inter", "dmserif-poppins"],
  PSYCHOTHERAPY: ["dmserif-poppins", "playfair-barlow"],
  VETERINARY: ["montserrat-inter", "anton-barlow"],
  CAR_WASH: ["bebas-oswald", "montserrat-inter"],
  AUTO_REPAIR: ["bebas-oswald", "anton-barlow"],
  PHOTO_STUDIO: ["bebas-oswald", "montserrat-inter"],
  TATTOO_PIERCING: ["bebas-oswald", "anton-barlow"],
  COACHING: ["bebas-oswald", "montserrat-inter"],
  PRIVATE_CLASSES: ["montserrat-inter", "dmserif-poppins"],
  TECH_SUPPORT: ["montserrat-inter", "bebas-oswald"],
  HOME_SERVICES: ["montserrat-inter", "playfair-poppins"],
  LAW_FIRM: ["playfair-poppins", "playfair-barlow"],
  OTHER: ["montserrat-inter", "dmserif-poppins"],
};

export function stylePaletteFor(
  segment: DesignSegment,
  mode: StylePaletteMode,
): StylePalette {
  return getStylePalette(segment, mode);
}
