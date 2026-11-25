/**
 * Gera o catálogo público da Fase 2: 10 famílias × 23 segmentos = 230 designs.
 *
 * Uso:
 *   npx tsx scripts/posts/build-catalog.ts \
 *     --qa-report tmp/design-qa/report.json \
 *     --failed tmp/design-qa/failed-designs.json
 *
 * O relatório e o arquivo de falhas são produzidos pelo QA automatizado.
 * Designs com falha permanecem `status: "draft"` e não são oferecidos no
 * catálogo. Sem QA válido (ou com caminho inválido), TODOS ficam em draft:
 * o gerador é fail-closed e nunca promove o catálogo por omissão.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DESIGN_FAMILIES } from "../../src/modules/posts/templates/_design/families";
import {
  evaluateCatalogQa,
  EXPECTED_DESIGN_COUNT,
  type CatalogQaDecision,
} from "./qa-policy";
import { getSkin } from "../../src/modules/posts/templates/_design/skins";
import {
  DESIGN_SEGMENTS,
  designSpecSchema,
  type DesignSegment,
  type DesignSpec,
} from "../../src/modules/posts/templates/_design/spec";

const ROOT = process.cwd();
const OUTPUT = path.join(
  ROOT,
  "src/modules/posts/templates/_design/catalog.generated.json"
);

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

type QaState = CatalogQaDecision;

function argValue(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  if (index < 0) return undefined;
  const value = process.argv[index + 1];
  return value && !value.startsWith("--") ? value : undefined;
}

function readQaState(): QaState {
  const reportArg = argValue("qa-report");
  const failedArg = argValue("failed");
  if (!reportArg || !failedArg) {
    return {
      trusted: false,
      failed: new Set(),
      reason: "QA ausente: informe --qa-report e --failed",
    };
  }

  try {
    const reportPath = path.resolve(process.cwd(), reportArg);
    const failedPath = path.resolve(process.cwd(), failedArg);
    if (!existsSync(reportPath)) {
      return { trusted: false, failed: new Set(), reason: `Relatório de QA inexistente: ${reportPath}` };
    }
    if (!existsSync(failedPath)) {
      return { trusted: false, failed: new Set(), reason: `Arquivo de falhas inexistente: ${failedPath}` };
    }

    const report = JSON.parse(readFileSync(reportPath, "utf8")) as {
      scope?: unknown;
      expectedRenders?: unknown;
      renders?: unknown;
      minRequiredDHashHamming?: unknown;
      failures?: unknown;
      failedDesignKeys?: unknown;
    };
    const failedFile = JSON.parse(readFileSync(failedPath, "utf8")) as {
      failedDesignKeys?: unknown;
    };
    return evaluateCatalogQa(report, failedFile);
  } catch (error) {
    return {
      trusted: false,
      failed: new Set(),
      reason: `QA ilegível: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

function buildCatalog(): { catalog: DesignSpec[]; qa: QaState } {
  const qa = readQaState();
  const catalog: DesignSpec[] = [];
  for (const segment of DESIGN_SEGMENTS) {
    const skin = getSkin(segment);
    const slug = SEGMENT_SLUGS[segment];
    DESIGN_FAMILIES.forEach((family, familyIndex) => {
      const key = `${slug}-${family.id}`;
      const palette = skin.palettes[familyIndex % skin.palettes.length];
      const spec = designSpecSchema.parse({
        key,
        version: 1,
        layoutId: family.id,
        segments: [segment],
        variant: {
          paletteId: palette.id,
          fontPair: family.fontPair,
          motif: family.motif,
          photoTreatment: family.photoTreatment,
          density: family.density,
        },
        slots: {},
        editable: { ...EDITABLE },
        status: qa.trusted && !qa.failed.has(key) ? "active" : "draft",
        promotional: family.promotional,
        commercialBlocks: family.commercialBlocks,
      });
      catalog.push(spec);
    });
  }
  return { catalog, qa };
}

function main(): void {
  const { catalog, qa } = buildCatalog();
  if (!qa.trusted) {
    console.warn(`[fail-closed] ${qa.reason}; todos os designs serão gravados como draft.`);
  }
  if (catalog.length !== EXPECTED_DESIGN_COUNT) {
    throw new Error(`Catálogo deve ter ${EXPECTED_DESIGN_COUNT} designs; encontrado ${catalog.length}`);
  }
  const keys = new Set(catalog.map((design) => design.key));
  if (keys.size !== catalog.length) throw new Error("Chave de design duplicada");
  mkdirSync(path.dirname(OUTPUT), { recursive: true });
  writeFileSync(OUTPUT, `${JSON.stringify(catalog, null, 2)}\n`, "utf8");

  const bySegment = new Map<DesignSegment, { active: number; draft: number }>();
  for (const segment of DESIGN_SEGMENTS) {
    const entries = catalog.filter((design) => design.segments.includes(segment));
    bySegment.set(segment, {
      active: entries.filter((design) => design.status === "active").length,
      draft: entries.filter((design) => design.status === "draft").length,
    });
  }
  const active = catalog.filter((design) => design.status === "active").length;
  const draft = catalog.length - active;
  console.log(`Catálogo gerado: ${catalog.length} designs (${active} active, ${draft} draft)`);
  console.log(`Arquivo: ${path.relative(ROOT, OUTPUT)} (${Buffer.byteLength(JSON.stringify(catalog))} bytes JSON)`);
  for (const [segment, counts] of bySegment) {
    console.log(`${segment}: ${counts.active} active / ${counts.draft} draft`);
  }
}

main();
