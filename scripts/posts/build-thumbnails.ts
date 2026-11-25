/**
 * Gera as miniaturas estáticas do catálogo (320 px, JPEG, hash no nome).
 *
 * Os dados são fixtures editoriais — nunca dados de cliente/post real. O
 * manifesto liga designKey+versão ao arquivo imutável.
 *
 * Uso: npx tsx scripts/posts/build-thumbnails.ts
 */
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { closePostRenderPool } from "../../src/shared/infra/worker/postRenderPool";
import { isAdvertisingRestricted } from "../../src/shared/segments/advertising";
import { DESIGN_CATALOG } from "../../src/modules/posts/templates/_design/catalog";
import { renderDesign } from "../../src/modules/posts/templates/_design/renderDesign";
import type { DesignData } from "../../src/modules/posts/templates/_design/spec";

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

async function main(): Promise<void> {
  mkdirSync(ASSET_DIR, { recursive: true });
  for (const file of readdirSync(ASSET_DIR)) {
    if (/^[0-9a-f]{64}\.jpg$/.test(file)) rmSync(path.join(ASSET_DIR, file));
  }
  mkdirSync(path.dirname(MANIFEST), { recursive: true });

  const entries: Array<{
    designKey: string;
    version: number;
    segment: string;
    file: string;
    sha256: string;
    bytes: number;
    width: number;
    height: number;
  }> = [];

  for (const design of DESIGN_CATALOG) {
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
    if (metadata.width !== 320 || metadata.height !== 400) {
      throw new Error(`Dimensão inesperada em ${design.key}: ${metadata.width}x${metadata.height}`);
    }
    const sha256 = createHash("sha256").update(result.buffer).digest("hex");
    const file = `${sha256}.jpg`;
    writeFileSync(path.join(ASSET_DIR, file), result.buffer);
    entries.push({
      designKey: design.key,
      version: design.version,
      segment,
      file,
      sha256,
      bytes: result.bytes,
      width: metadata.width,
      height: metadata.height,
    });
    process.stdout.write(`thumbnail ${entries.length}/${DESIGN_CATALOG.length} ${design.key}\n`);
  }

  writeFileSync(
    MANIFEST,
    `${JSON.stringify({ generatedAt: new Date().toISOString().slice(0, 10), thumbnails: entries }, null, 2)}\n`,
    "utf8"
  );
  console.log(`Miniaturas geradas: ${entries.length}`);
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
