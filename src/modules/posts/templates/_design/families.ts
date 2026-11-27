/**
 * Manifesto das 14 famílias: 10 legadas da Fase 2 + 4 do lote A.
 *
 * O layout (composição) continua em código; este manifesto só declara a
 * identidade da família, a variante-base e os blocos comerciais possíveis.
 * O catálogo deriva dele 1 design por segmento (14 × 23 = 322).
 */
import type {
  DesignCommercialBlock,
  DesignContentBlock,
  DesignFormat,
  DesignVariant,
  FontPairKey,
} from "./spec";

const ALL_COMMERCIAL_BLOCKS: DesignCommercialBlock[] = [
  "promo",
  "price",
  "services",
  "validity",
];

const ALL_CONTENT_BLOCKS: DesignContentBlock[] = [
  "logo",
  "businessName",
  "headline",
  "tagline",
  "cta",
  "contacts",
  "services",
  "promo",
  "validity",
  "qr",
];

export type DesignFamilyCapabilities = {
  formats: DesignFormat[];
  requiredBlocks: DesignContentBlock[];
  optionalBlocks: DesignContentBlock[];
  photo: "none" | "optional" | "required";
  serviceCapacity: { min: number; max: number };
  promotion: boolean;
  qr: boolean;
};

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
  /** Par recomendado por segmento; as famílias legadas usam `fontPair`. */
  fontPairStrategy?: "primary" | "secondary";
  /** Capacidade declarada — presente nas famílias do lote A. */
  capabilities?: DesignFamilyCapabilities;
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
  // ── Lote A da Fase A (Design v3) ─────────────────────────────────────────
  {
    id: "grade-modular",
    label: "Grade modular",
    commercialBlocks: [...ALL_COMMERCIAL_BLOCKS],
    promotional: false,
    fontPair: "montserrat-inter",
    fontPairStrategy: "primary",
    motif: "grid",
    photoTreatment: "optional",
    density: "full",
    capabilities: {
      formats: ["square", "portrait", "story"],
      requiredBlocks: [],
      optionalBlocks: [...ALL_CONTENT_BLOCKS],
      photo: "optional",
      serviceCapacity: { min: 0, max: 8 },
      promotion: true,
      qr: true,
    },
  },
  {
    id: "ticket-servicos",
    label: "Ticket de serviços",
    commercialBlocks: [...ALL_COMMERCIAL_BLOCKS],
    promotional: true,
    fontPair: "montserrat-inter",
    fontPairStrategy: "secondary",
    motif: "frame",
    photoTreatment: "optional",
    density: "full",
    capabilities: {
      formats: ["square", "portrait", "story"],
      requiredBlocks: [],
      optionalBlocks: [...ALL_CONTENT_BLOCKS],
      photo: "optional",
      serviceCapacity: { min: 0, max: 8 },
      promotion: true,
      qr: true,
    },
  },
  {
    id: "spotlight-circulo",
    label: "Spotlight circular",
    commercialBlocks: [...ALL_COMMERCIAL_BLOCKS],
    promotional: false,
    fontPair: "montserrat-inter",
    fontPairStrategy: "primary",
    motif: "dots",
    photoTreatment: "optional",
    density: "airy",
    capabilities: {
      formats: ["square", "portrait", "story"],
      requiredBlocks: [],
      optionalBlocks: [...ALL_CONTENT_BLOCKS],
      photo: "optional",
      serviceCapacity: { min: 0, max: 8 },
      promotion: true,
      qr: true,
    },
  },
  {
    id: "ribbon-editorial",
    label: "Ribbon editorial",
    commercialBlocks: [...ALL_COMMERCIAL_BLOCKS],
    promotional: false,
    fontPair: "montserrat-inter",
    fontPairStrategy: "secondary",
    motif: "diagonal",
    photoTreatment: "optional",
    density: "full",
    capabilities: {
      formats: ["square", "portrait", "story"],
      requiredBlocks: [],
      optionalBlocks: [...ALL_CONTENT_BLOCKS],
      photo: "optional",
      serviceCapacity: { min: 0, max: 8 },
      promotion: true,
      qr: true,
    },
  },
];

/** As dez famílias legadas mantêm posição, chave e variantes originais. */
export const LEGACY_DESIGN_FAMILY_COUNT = 10;
export const LEGACY_DESIGN_FAMILY_IDS = DESIGN_FAMILIES.slice(
  0,
  LEGACY_DESIGN_FAMILY_COUNT,
).map((family) => family.id);

/** Famílias aditivas do lote A da Fase A. */
export const PHASE_A_DESIGN_FAMILY_IDS = DESIGN_FAMILIES.slice(
  LEGACY_DESIGN_FAMILY_COUNT,
).map((family) => family.id);

export const DESIGN_FAMILY_IDS = DESIGN_FAMILIES.map((family) => family.id);
