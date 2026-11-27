/**
 * Gera as miniaturas estáticas do catálogo (320 px, JPEG, hash no nome).
 *
 * A geração é append-only: entradas já presentes no manifesto são preservadas
 * e nunca são rerenderizadas. Apenas identidades `designKey@version` ausentes
 * são renderizadas, e os arquivos novos são criados sem sobrescrever nada.
 *
 * Os dados são fixtures editoriais — nunca dados de cliente/post real. O
 * manifesto liga designKey+versão ao arquivo imutável.
 *
 * Uso: npx tsx scripts/posts/build-thumbnails.ts
 */
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { closePostRenderPool } from "../../src/shared/infra/worker/postRenderPool";
import { isAdvertisingRestricted } from "../../src/shared/segments/advertising";
import { DESIGN_CATALOG } from "../../src/modules/posts/templates/_design/catalog";
import { renderDesign } from "../../src/modules/posts/templates/_design/renderDesign";
import type { DesignData } from "../../src/modules/posts/templates/_design/spec";
import {
  designThumbnailIdentity,
  mergeDesignThumbnailManifest,
  parseDesignThumbnailManifest,
  serializeDesignThumbnailManifest,
  type DesignThumbnailEntry,
  type DesignThumbnailManifest,
} from "../../src/modules/posts/services/designThumbnailManifest";

const ROOT = process.cwd();
const ASSET_DIR = path.join(
  ROOT,
  "src/modules/posts/templates/assets/thumbnails"
);
const MANIFEST = path.join(
  ROOT,
  "src/modules/posts/templates/_design/thumbnails/manifest.json"
);

const EXAMPLE_DATA: DesignData = {
  businessName: "Estúdio Exemplo",
  headline: "Um momento cuidado só para você",
  highlight: "agende seu horário",
  tagline: "Experiência, técnica e um atendimento feito para você.",
  cta: "Reserve seu horário",
  whatsapp: "(11) 99999-0000",
  instagram: "@estudioexemplo",
  address: "Av. das Arvores, 100",
  services: [
    { name: "Consulta inicial", price: 80, icon: "calendar-days" },
    { name: "Sessão personalizada", price: 120, icon: "sparkles" },
  ],
  promo: {
    kind: "percent",
    percent: 15,
    promoLabel: "de desconto",
    promoUnit: "na primeira visita",
  },
  validUntil: "Válido até 30/11",
};

type ExistingManifest = {
  manifest: DesignThumbnailManifest;
  raw: string | null;
};

type RenderedThumbnail = {
  entry: DesignThumbnailEntry;
  buffer: Buffer;
};

function readExistingManifest(): ExistingManifest {
  if (!existsSync(MANIFEST)) {
    return {
      manifest: {
        generatedAt: new Date().toISOString().slice(0, 10),
        thumbnails: [],
      },
      raw: null,
    };
  }

  const raw = readFileSync(MANIFEST, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(
      `Manifesto de miniaturas não é um JSON válido: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
  }

  return {
    manifest: parseDesignThumbnailManifest(parsed),
    raw,
  };
}

/** Falha antes de qualquer render quando uma entrada existente não é íntegra. */
function assertExistingFilesAreIntact(
  manifest: DesignThumbnailManifest
): void {
  for (const entry of manifest.thumbnails) {
    const absolute = path.join(ASSET_DIR, entry.file);
    if (!existsSync(absolute)) {
      throw new Error(
        `Arquivo de miniatura existente está ausente: ${entry.designKey}@${entry.version} → ${entry.file}`
      );
    }

    const buffer = readFileSync(absolute);
    const digest = createHash("sha256").update(buffer).digest("hex");
    if (
      digest !== entry.sha256 ||
      entry.file !== `${entry.sha256}.jpg` ||
      buffer.length !== entry.bytes
    ) {
      throw new Error(
        `Arquivo de miniatura existente foi alterado: ${entry.designKey}@${entry.version} → ${entry.file}`
      );
    }
  }
}

/** Não remove órfãos: um diretório inconsistente exige intervenção manual. */
function assertNoOrphanFiles(manifest: DesignThumbnailManifest): void {
  if (!existsSync(ASSET_DIR)) return;
  const manifestFiles = new Set(manifest.thumbnails.map((entry) => entry.file));
  const orphanFiles = readdirSync(ASSET_DIR)
    .filter((name) => !manifestFiles.has(name))
    .sort();
  if (orphanFiles.length > 0) {
    throw new Error(
      `Há arquivos órfãos no diretório de miniaturas; nenhum arquivo será apagado: ${orphanFiles.join(", ")}`
    );
  }
}

function assertCatalogIdentitiesAreUnique(): void {
  const seen = new Set<string>();
  for (const design of DESIGN_CATALOG) {
    const identity = designThumbnailIdentity({
      designKey: design.key,
      version: design.version,
    });
    if (seen.has(identity)) {
      throw new Error(`Identidade duplicada no catálogo: ${identity}`);
    }
    seen.add(identity);
  }
}

/** Um filename só pode pertencer a uma identidade `designKey@version`. */
function assertRenderedFilenamesAreUnique(
  existing: DesignThumbnailManifest,
  rendered: readonly RenderedThumbnail[]
): void {
  const owners = new Map(
    existing.thumbnails.map((entry) => [
      entry.file,
      designThumbnailIdentity(entry),
    ])
  );

  for (const item of rendered) {
    const identity = designThumbnailIdentity(item.entry);
    const owner = owners.get(item.entry.file);
    if (owner && owner !== identity) {
      throw new Error(
        `Filename em conflito: ${item.entry.file} pertence a ${owner} e ${identity}`
      );
    }
    if (owner === identity) {
      throw new Error(`Entrada duplicada no manifesto: ${identity}`);
    }
    owners.set(item.entry.file, identity);
  }
}

function writeThumbnailExclusively(item: RenderedThumbnail): void {
  const absolute = path.join(ASSET_DIR, item.entry.file);
  try {
    writeFileSync(absolute, item.buffer, { flag: "wx" });
  } catch (error) {
    const code =
      typeof error === "object" && error !== null && "code" in error
        ? String(error.code)
        : "";
    if (code === "EEXIST") {
      throw new Error(
        `Arquivo de miniatura já existe; refusing to overwrite: ${item.entry.file}`
      );
    }
    throw error;
  }
}

/**
 * Substitui o manifesto por rename no mesmo diretório. O conteúdo anterior é
 * comparado antes do rename para não perder uma atualização concorrente.
 */
function writeManifestAtomically(
  target: string,
  contents: string,
  expectedRaw: string | null
): void {
  mkdirSync(path.dirname(target), { recursive: true });
  const temporary = path.join(
    path.dirname(target),
    `.${path.basename(target)}.${process.pid}.${randomUUID()}.tmp`
  );
  let descriptor: number | undefined;

  try {
    descriptor = openSync(temporary, "wx", 0o644);
    writeFileSync(descriptor, contents, "utf8");
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = undefined;

    const currentRaw = existsSync(target) ? readFileSync(target, "utf8") : null;
    if (currentRaw !== expectedRaw) {
      throw new Error(
        "O manifesto mudou durante a geração; nenhuma entrada foi sobrescrita."
      );
    }

    renameSync(temporary, target);
  } catch (error) {
    if (descriptor !== undefined) closeSync(descriptor);
    if (existsSync(temporary)) unlinkSync(temporary);
    throw error;
  }
}

async function renderMissingThumbnails(
  missingDesigns: typeof DESIGN_CATALOG
): Promise<RenderedThumbnail[]> {
  const rendered: RenderedThumbnail[] = [];

  for (const [index, design] of missingDesigns.entries()) {
    const segment = design.segments[0];
    const { result } = await renderDesign({
      designKey: design.key,
      designVersion: design.version,
      segment,
      data: EXAMPLE_DATA,
      format: "portrait",
      preview: true,
      previewWidth: 320,
      advertisingRestricted: isAdvertisingRestricted(segment),
    });
    const metadata = await sharp(result.buffer).metadata();
    if (metadata.format !== "jpeg" || metadata.width !== 320 || metadata.height !== 400) {
      throw new Error(
        `Dimensão ou formato inesperado em ${design.key}@${design.version}: ${metadata.format} ${metadata.width}x${metadata.height}`
      );
    }

    const sha256 = createHash("sha256").update(result.buffer).digest("hex");
    const file = `${sha256}.jpg`;
    rendered.push({
      entry: {
        designKey: design.key,
        version: design.version,
        segment,
        file,
        sha256,
        bytes: result.buffer.length,
        width: metadata.width,
        height: metadata.height,
      },
      buffer: result.buffer,
    });
    process.stdout.write(
      `thumbnail ${index + 1}/${missingDesigns.length} ${design.key}@${design.version}\n`
    );
  }

  return rendered;
}

async function main(): Promise<void> {
  const existing = readExistingManifest();
  mkdirSync(ASSET_DIR, { recursive: true });

  assertCatalogIdentitiesAreUnique();
  assertExistingFilesAreIntact(existing.manifest);
  assertNoOrphanFiles(existing.manifest);

  const existingIdentities = new Set(
    existing.manifest.thumbnails.map((entry) => designThumbnailIdentity(entry))
  );
  const missingDesigns = DESIGN_CATALOG.filter(
    (design) =>
      !existingIdentities.has(
        designThumbnailIdentity({
          designKey: design.key,
          version: design.version,
        })
      )
  );

  if (missingDesigns.length === 0) {
    console.log(
      `Nenhuma miniatura ausente; ${existing.manifest.thumbnails.length} entradas preservadas.`
    );
    console.log("Nenhum arquivo ou manifesto foi alterado.");
    return;
  }

  const rendered = await renderMissingThumbnails(missingDesigns);
  assertRenderedFilenamesAreUnique(existing.manifest, rendered);

  for (const item of rendered) writeThumbnailExclusively(item);

  const additions = rendered.map((item) => item.entry);
  const merged = mergeDesignThumbnailManifest(existing.manifest, additions);
  writeManifestAtomically(
    MANIFEST,
    serializeDesignThumbnailManifest(merged),
    existing.raw
  );

  console.log(
    `Miniaturas existentes preservadas: ${existing.manifest.thumbnails.length}`
  );
  console.log(`Miniaturas novas renderizadas: ${rendered.length}`);
  console.log(`Entradas acumuladas no manifesto: ${merged.thumbnails.length}`);
  console.log(`generatedAt preservado: ${merged.generatedAt}`);
  console.log(`Manifesto: ${path.relative(ROOT, MANIFEST)}`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closePostRenderPool();
  });
