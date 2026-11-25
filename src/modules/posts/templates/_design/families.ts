/**
 * Manifesto das 10 famílias da Fase 2.
 *
 * O layout (composição) continua em código; este manifesto só declara a
 * identidade da família, a variante-base e os blocos comerciais possíveis.
 * O catálogo deriva dele 1 design por segmento (10 × 23 = 230).
 */
import type {
  DesignCommercialBlock,
  DesignVariant,
  FontPairKey,
} from "./spec";

const ALL_COMMERCIAL_BLOCKS: DesignCommercialBlock[] = [
  "promo",
  "price",
  "services",
  "validity",
];

export type DesignFamilyDefinition = {
  id: string;
  label: string;
  /** Blocos removidos/bloqueados pelo gate advertisingRestricted. */
  commercialBlocks: DesignCommercialBlock[];
  /** Desenho comercial por natureza (não oferecido no gate restrito). */
  promotional: boolean;
  fontPair: FontPairKey;
  motif: DesignVariant["motif"];
  photoTreatment: DesignVariant["photoTreatment"];
  density: DesignVariant["density"];
};

export const DESIGN_FAMILIES: DesignFamilyDefinition[] = [
  {
    id: "ouro-escuro",
    label: "Dourado escuro",
    commercialBlocks: ["promo", "validity"],
    promotional: false,
    fontPair: "anton-barlow",
    motif: "lines",
    photoTreatment: "full",
    density: "full",
  },
  {
    id: "split-claro",
    label: "Split claro",
    commercialBlocks: [...ALL_COMMERCIAL_BLOCKS],
    promotional: false,
    fontPair: "montserrat-inter",
    motif: "diagonal",
    photoTreatment: "cutout",
    density: "airy",
  },
  {
    id: "poster-promo",
    label: "Pôster promo",
    commercialBlocks: [...ALL_COMMERCIAL_BLOCKS],
    promotional: true,
    fontPair: "bebas-oswald",
    motif: "dots",
    photoTreatment: "none",
    density: "full",
  },
  {
    id: "editorial",
    label: "Editorial",
    commercialBlocks: [...ALL_COMMERCIAL_BLOCKS],
    promotional: false,
    fontPair: "playfair-barlow",
    motif: "frame",
    photoTreatment: "cutout",
    density: "airy",
  },
  {
    id: "neon-vidro",
    label: "Neon e vidro",
    commercialBlocks: [...ALL_COMMERCIAL_BLOCKS],
    promotional: false,
    fontPair: "anton-barlow",
    motif: "dots",
    photoTreatment: "duotone",
    density: "airy",
  },
  {
    id: "vale-presente",
    label: "Vale-presente",
    commercialBlocks: [...ALL_COMMERCIAL_BLOCKS],
    promotional: true,
    fontPair: "dmserif-poppins",
    motif: "texture",
    photoTreatment: "none",
    density: "full",
  },
  {
    id: "retro-vintage",
    label: "Retrô e vintage",
    commercialBlocks: [...ALL_COMMERCIAL_BLOCKS],
    promotional: false,
    fontPair: "playfair-poppins",
    motif: "texture",
    photoTreatment: "none",
    density: "full",
  },
  {
    id: "foto-cheia-cartao",
    label: "Foto cheia com cartão",
    commercialBlocks: [...ALL_COMMERCIAL_BLOCKS],
    promotional: false,
    fontPair: "montserrat-inter",
    motif: "none",
    photoTreatment: "full",
    density: "airy",
  },
  {
    id: "geometrico-colorido",
    label: "Geométrico colorido",
    commercialBlocks: [...ALL_COMMERCIAL_BLOCKS],
    promotional: false,
    fontPair: "bebas-oswald",
    motif: "diagonal",
    photoTreatment: "none",
    density: "full",
  },
  {
    id: "tipografico-minimo",
    label: "Tipográfico mínimo",
    commercialBlocks: [...ALL_COMMERCIAL_BLOCKS],
    promotional: false,
    fontPair: "dmserif-poppins",
    motif: "lines",
    photoTreatment: "none",
    density: "airy",
  },
];

export const DESIGN_FAMILY_IDS = DESIGN_FAMILIES.map((family) => family.id);
