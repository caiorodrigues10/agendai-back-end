import { createHash } from "node:crypto";
import {
  DESIGN_FAMILIES,
  LEGACY_DESIGN_FAMILY_COUNT,
} from "./families";
import { getSkin } from "./skins";
import { SEGMENT_RECOMMENDED_FONT_PAIRS } from "./style";
import {
  DESIGN_SEGMENTS,
  designSpecSchema,
  type DesignSegment,
  type DesignSpec,
} from "./spec";

export type CatalogCandidate = Omit<DesignSpec, "status">;

export type CatalogInventoryEntry = {
  key: string;
  version: number;
  segment: DesignSegment;
  family: string;
  formats: readonly string[];
};

const SEGMENT_SLUGS: Record<DesignSegment, string> = {
  BARBERSHOP: "barbershop",
  HAIR_SALON: "hair-salon",
  BEAUTY_STUDIO: "beauty-studio",
  NAIL_STUDIO: "nail-studio",
  LASH_BROW_STUDIO: "lash-brow-studio",
  AESTHETICS: "aesthetics",
  SPA: "spa",
  PETSHOP: "petshop",
  MAKEUP_STUDIO: "makeup-studio",
  PHYSIOTHERAPY: "physiotherapy",
  NUTRITION: "nutrition",
  PSYCHOTHERAPY: "psychotherapy",
  VETERINARY: "veterinary",
  CAR_WASH: "car-wash",
  AUTO_REPAIR: "auto-repair",
  PHOTO_STUDIO: "photo-studio",
  TATTOO_PIERCING: "tattoo-piercing",
  COACHING: "coaching",
  PRIVATE_CLASSES: "private-classes",
  TECH_SUPPORT: "tech-support",
  HOME_SERVICES: "home-services",
  LAW_FIRM: "law-firm",
  OTHER: "other",
};

const EDITABLE = {
  businessName: { maxChars: 120, canHide: true, canMove: true },
  headline: { maxChars: 200, canHide: false, canMove: true, minScale: 0.7, maxScale: 1.4 },
  highlight: { maxChars: 60, canHide: true, canMove: true },
  tagline: { maxChars: 160, canHide: true, canMove: true },
  cta: { maxChars: 60, canHide: true, canMove: true },
  contacts: { maxChars: 120, canHide: true, canMove: true },
  logo: { canHide: true, canMove: true },
  services: { maxChars: 500, canHide: true, canMove: true },
  promo: { maxChars: 80, canHide: true, canMove: true },
  validUntil: { maxChars: 40, canHide: true, canMove: true },
  qr: { maxChars: 300, canHide: true, canMove: true },
} as const;

function appendFamilies(
  candidate: CatalogCandidate[],
  segment: DesignSegment,
  families: typeof DESIGN_FAMILIES,
): void {
  const skin = getSkin(segment);
  const slug = SEGMENT_SLUGS[segment];
  const recommended = SEGMENT_RECOMMENDED_FONT_PAIRS[segment];
  for (const family of families) {
    const familyIndex = DESIGN_FAMILIES.findIndex((entry) => entry.id === family.id);
    const palette = skin.palettes[familyIndex % skin.palettes.length];
    const fontPair = family.fontPairStrategy
      ? recommended[family.fontPairStrategy === "primary" ? 0 : 1]
      : family.fontPair;
    const parsed = designSpecSchema.parse({
      key: `${slug}-${family.id}`,
      version: 1,
      layoutId: family.id,
      segments: [segment],
      variant: {
        paletteId: palette.id,
        fontPair,
        motif: family.motif,
        photoTreatment: family.photoTreatment,
        density: family.density,
      },
      slots: {},
      editable: { ...EDITABLE },
      status: "draft",
      promotional: family.promotional,
      commercialBlocks: family.commercialBlocks,
      ...(family.capabilities ? { capabilities: family.capabilities } : {}),
    });
    const { status: _status, ...withoutStatus } = parsed;
    candidate.push(withoutStatus);
  }
}

/**
 * Plano puro do catálogo: 230 legado primeiro e 92 do lote A depois.
 * O status pertence à publicação e, por isso, não faz parte do candidato.
 */
export function buildCatalogCandidate(): CatalogCandidate[] {
  const candidate: CatalogCandidate[] = [];
  const legacyFamilies = DESIGN_FAMILIES.slice(0, LEGACY_DESIGN_FAMILY_COUNT);
  const phaseAFamilies = DESIGN_FAMILIES.slice(LEGACY_DESIGN_FAMILY_COUNT);
  for (const segment of DESIGN_SEGMENTS) appendFamilies(candidate, segment, legacyFamilies);
  for (const segment of DESIGN_SEGMENTS) appendFamilies(candidate, segment, phaseAFamilies);
  return candidate;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([left], [right]) => left.localeCompare(right));
  return `{${entries
    .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
    .join(",")}}`;
}

/** Fingerprint estável do candidato, sem o status de publicação. */
export function catalogCandidateFingerprint(candidate: readonly CatalogCandidate[]): string {
  const withoutStatus = candidate.map((design) => {
    const { status: _status, ...rest } = design as CatalogCandidate & {
      status?: unknown;
    };
    return rest;
  });
  return createHash("sha256").update(canonicalJson(withoutStatus)).digest("hex");
}

export function catalogCandidateInventory(
  candidate: readonly CatalogCandidate[],
): CatalogInventoryEntry[] {
  return candidate.map((design) => ({
    key: design.key,
    version: design.version,
    segment: design.segments[0],
    family: design.layoutId,
    formats: design.capabilities?.formats ?? ["square", "portrait", "story"],
  }));
}
