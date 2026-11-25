/**
 * Peles (skins) por segmento — dados puros, sem lógica.
 *
 * Uma pele traz: 3 paletas, par tipográfico preferido, até 8 ícones,
 * ícone-herói, vocabulário PT-BR (sugestões do editor, nunca no render) e a
 * arte de fallback `<segmento>-a`. As variantes `-b`/`-c` caem no fallback
 * `-a` quando a arte opcional não existe.
 */
import type { FontPairKey, DesignSegment } from "./spec";
import type { IconName } from "./primitives/icons";
import { BARBERSHOP_SKIN } from "./skins/barbershop";
import { HAIR_SALON_SKIN } from "./skins/hair-salon";
import { BEAUTY_STUDIO_SKIN } from "./skins/beauty-studio";
import { NAIL_STUDIO_SKIN } from "./skins/nail-studio";
import { LASH_BROW_STUDIO_SKIN } from "./skins/lash-brow-studio";
import { AESTHETICS_SKIN } from "./skins/aesthetics";
import { SPA_SKIN } from "./skins/spa";
import { PETSHOP_SKIN } from "./skins/petshop";
import { MAKEUP_STUDIO_SKIN } from "./skins/makeup-studio";
import { PHYSIOTHERAPY_SKIN } from "./skins/physiotherapy";
import { NUTRITION_SKIN } from "./skins/nutrition";
import { PSYCHOTHERAPY_SKIN } from "./skins/psychotherapy";
import { VETERINARY_SKIN } from "./skins/veterinary";
import { CAR_WASH_SKIN } from "./skins/car-wash";
import { AUTO_REPAIR_SKIN } from "./skins/auto-repair";
import { PHOTO_STUDIO_SKIN } from "./skins/photo-studio";
import { TATTOO_PIERCING_SKIN } from "./skins/tattoo-piercing";
import { COACHING_SKIN } from "./skins/coaching";
import { PRIVATE_CLASSES_SKIN } from "./skins/private-classes";
import { TECH_SUPPORT_SKIN } from "./skins/tech-support";
import { HOME_SERVICES_SKIN } from "./skins/home-services";
import { LAW_FIRM_SKIN } from "./skins/law-firm";
import { OTHER_SKIN } from "./skins/other";

export type SkinPalette = {
  id: string;
  label: string;
  bg: string;
  panel: string;
  accent: string;
  text: string;
  muted: string;
};

export type SegmentSkin = {
  segment: DesignSegment;
  palettes: SkinPalette[];
  preferredFontPair: FontPairKey;
  /** Biblioteca de ícones do segmento (até 8; o layout usa os que quiser). */
  icons: IconName[];
  /** Ícone representativo da pele, usado como elemento decorativo/sugestão. */
  heroIcon: IconName;
  /** Base do stock usada quando o dono não sobe foto; a variante é determinística. */
  photoFallback: string | null;
  /** Sugestões de texto por intenção — placeholder/editor, nunca no render. */
  vocabulary: Partial<Record<"headline" | "highlight" | "tagline" | "cta", string>>;
  /** Restrição R1: lista branca de layouts (ausente = todos permitidos). */
  allowedLayouts?: string[];
};

const SKINS: Record<DesignSegment, SegmentSkin> = {
  BARBERSHOP: BARBERSHOP_SKIN,
  HAIR_SALON: HAIR_SALON_SKIN,
  BEAUTY_STUDIO: BEAUTY_STUDIO_SKIN,
  NAIL_STUDIO: NAIL_STUDIO_SKIN,
  LASH_BROW_STUDIO: LASH_BROW_STUDIO_SKIN,
  AESTHETICS: AESTHETICS_SKIN,
  SPA: SPA_SKIN,
  PETSHOP: PETSHOP_SKIN,
  MAKEUP_STUDIO: MAKEUP_STUDIO_SKIN,
  PHYSIOTHERAPY: PHYSIOTHERAPY_SKIN,
  NUTRITION: NUTRITION_SKIN,
  PSYCHOTHERAPY: PSYCHOTHERAPY_SKIN,
  VETERINARY: VETERINARY_SKIN,
  CAR_WASH: CAR_WASH_SKIN,
  AUTO_REPAIR: AUTO_REPAIR_SKIN,
  PHOTO_STUDIO: PHOTO_STUDIO_SKIN,
  TATTOO_PIERCING: TATTOO_PIERCING_SKIN,
  COACHING: COACHING_SKIN,
  PRIVATE_CLASSES: PRIVATE_CLASSES_SKIN,
  TECH_SUPPORT: TECH_SUPPORT_SKIN,
  HOME_SERVICES: HOME_SERVICES_SKIN,
  LAW_FIRM: LAW_FIRM_SKIN,
  OTHER: OTHER_SKIN,
};

/** Pele específica do segmento (as 23-segmentos têm pele própria). */
export function getSkin(segment: DesignSegment): SegmentSkin {
  return SKINS[segment] ?? { ...OTHER_SKIN, segment };
}

/** Segmentos com pele própria implementada. */
export function implementedSkinSegments(): DesignSegment[] {
  return Object.keys(SKINS) as DesignSegment[];
}

export { OTHER_SKIN as NEUTRAL_SKIN };
