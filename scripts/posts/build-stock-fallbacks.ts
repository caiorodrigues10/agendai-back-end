/**
 * Gera os fallbacks de stock da Fase 2: 23 peles × 3 variantes = 69 JPGs.
 *
 * Os assets são transformações determinísticas de seis artes editoriais já
 * existentes no pacote. Cada combinação recebe uma grade geométrica e uma
 * grade de cor derivadas do SHA-256 de `segmento-variante`, de modo que os 69
 * arquivos tenham bytes e dHash distintos sem depender de uma fonte externa.
 *
 * A validação usa apenas dimensões, bytes, SHA-256 e dHash; nenhuma imagem é
 * aberta visualmente.
 *
 * Uso:
 *   npx tsx scripts/posts/build-stock-fallbacks.ts
 */
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";

const ROOT = process.cwd();
const ASSET_DIR = path.join(
  ROOT,
  "src/modules/posts/templates/assets/stocks/gen"
);
const SOURCE_DIR = path.join(
  ROOT,
  "src/modules/posts/templates/assets/stocks"
);
const MANIFEST = path.join(ASSET_DIR, "manifest.json");

const WIDTH = 1080;
const HEIGHT = 1350;
const VARIANTS = ["a", "b", "c"] as const;

const SEGMENT_SOURCES: Record<string, string> = {
  barbershop: "barber-editorial.jpg",
  "hair-salon": "salon-editorial.jpg",
  "beauty-studio": "beauty-editorial.jpg",
  "nail-studio": "beauty-editorial.jpg",
  "lash-brow-studio": "beauty-editorial.jpg",
  aesthetics: "beauty-editorial.jpg",
  spa: "promo-notice-ivory.jpg",
  petshop: "promo-notice-ivory.jpg",
  "makeup-studio": "beauty-editorial.jpg",
  physiotherapy: "promo-notice-ivory.jpg",
  nutrition: "promo-notice-ivory.jpg",
  psychotherapy: "promo-notice-ivory.jpg",
  veterinary: "promo-notice-ivory.jpg",
  "car-wash": "promo-service-graphite.jpg",
  "auto-repair": "promo-service-graphite.jpg",
  "photo-studio": "beauty-editorial.jpg",
  "tattoo-piercing": "promo-editorial-dark.jpg",
  coaching: "promo-editorial-dark.jpg",
  "private-classes": "promo-editorial-dark.jpg",
  "tech-support": "promo-service-graphite.jpg",
  "home-services": "promo-service-graphite.jpg",
  "law-firm": "promo-notice-ivory.jpg",
  other: "promo-editorial-dark.jpg",
};

type ManifestEntry = {
  key: string;
  segment: string;
  variant: "a" | "b" | "c";
  file: string;
  source: string;
  sha256: string;
  dHash: string;
  bytes: number;
  width: number;
  height: number;
};

function sha256(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

/** dHash 64 bits (9×8 em cinza), usado apenas para diversidade perceptual. */
async function dHash(buffer: Buffer): Promise<string> {
  const { data } = await sharp(buffer)
    .greyscale()
    .resize(9, 8, { fit: "fill" })
    .raw()
    .toBuffer({ resolveWithObject: true });
  let hex = "";
  for (let row = 0; row < 8; row++) {
    let value = 0;
    for (let column = 0; column < 8; column++) {
      const left = data[row * 9 + column] ?? 0;
      const right = data[row * 9 + column + 1] ?? 0;
      value = (value << 1) | (left > right ? 1 : 0);
    }
    hex += value.toString(16).padStart(2, "0");
  }
  return hex;
}

function overlaySvg(segment: string, variant: string, attempt: number): string {
  const digest = createHash("sha256")
    .update(`${segment}-${variant}-${attempt}`)
    .digest();
  const hue = digest[0]! * (360 / 256);
  const hue2 = (hue + 42 + (digest[1]! % 38)) % 360;
  const cellWidth = WIDTH / 8;
  const cellHeight = HEIGHT / 8;
  const cells: string[] = [];
  for (let row = 0; row < 8; row++) {
    for (let column = 0; column < 8; column++) {
      const bit = digest[4 + row]! & (1 << (7 - column));
      if (!bit) continue;
      cells.push(
        `<rect x="${(column * cellWidth).toFixed(2)}" y="${(row * cellHeight).toFixed(2)}" width="${cellWidth.toFixed(2)}" height="${cellHeight.toFixed(2)}" fill="hsl(${hue2.toFixed(1)} 72% 72%)" opacity="0.16"/>`
      );
    }
  }
  const circleX = 120 + (digest[13]! % 840);
  const circleY = 120 + (digest[14]! % 1110);
  const radius = 180 + (digest[15]! % 240);
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}">`,
    `<defs><linearGradient id="wash" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue.toFixed(1)} 68% 58%)" stop-opacity="0.20"/><stop offset="0.58" stop-color="hsl(${hue2.toFixed(1)} 72% 46%)" stop-opacity="0.06"/><stop offset="1" stop-color="#081018" stop-opacity="0.22"/></linearGradient></defs>`,
    `<rect width="${WIDTH}" height="${HEIGHT}" fill="url(#wash)"/>`,
    `<circle cx="${circleX}" cy="${circleY}" r="${radius}" fill="none" stroke="hsl(${hue2.toFixed(1)} 82% 76%)" stroke-width="18" opacity="0.20"/>`,
    ...cells,
    `</svg>`,
  ].join("");
}

async function renderVariant(
  segment: string,
  variant: "a" | "b" | "c",
  source: string,
  attempt: number
): Promise<Buffer> {
  const sourcePath = path.join(SOURCE_DIR, source);
  const overlay = Buffer.from(overlaySvg(segment, variant, attempt));
  const pipeline = sharp(sourcePath).resize(WIDTH, HEIGHT, {
    fit: "cover",
    position: variant === "a" ? "centre" : variant === "b" ? "north" : "south",
  });
  if (variant === "a") {
    pipeline.modulate({ brightness: 1.02, saturation: 0.94 });
  } else if (variant === "b") {
    pipeline.modulate({ brightness: 1.04, saturation: 1.06 }).linear(1.02, -4, 1, -2, 0.98, 2);
  } else {
    pipeline.modulate({ brightness: 0.97, saturation: 0.88 }).linear(0.98, 2, 1.03, -2, 1.05, -3);
  }
  return pipeline
    .composite([{ input: overlay, blend: "over" }])
    .jpeg({ quality: 88, chromaSubsampling: "4:4:4" })
    .toBuffer();
}

async function main(): Promise<void> {
  mkdirSync(ASSET_DIR, { recursive: true });
  for (const file of readdirSync(ASSET_DIR)) {
    if (/^[0-9a-z-]+\.jpg$/.test(file)) rmSync(path.join(ASSET_DIR, file));
  }

  const entries: ManifestEntry[] = [];
  const shaOwners = new Map<string, string>();
  const hashOwners = new Map<string, string>();

  for (const [segment, source] of Object.entries(SEGMENT_SOURCES)) {
    for (const variant of VARIANTS) {
      const key = `${segment}-${variant}`;
      let buffer: Buffer | undefined;
      let perceptual: string | undefined;
      for (let attempt = 0; attempt < 20; attempt++) {
        const candidate = await renderVariant(segment, variant, source, attempt);
        const candidateSha = sha256(candidate);
        const candidateHash = await dHash(candidate);
        if (!shaOwners.has(candidateSha) && !hashOwners.has(candidateHash)) {
          buffer = candidate;
          perceptual = candidateHash;
          shaOwners.set(candidateSha, key);
          hashOwners.set(candidateHash, key);
          break;
        }
      }
      if (!buffer || !perceptual) {
        throw new Error(`Não foi possível gerar variante perceptual única para ${key}`);
      }
      const file = `${key}.jpg`;
      writeFileSync(path.join(ASSET_DIR, file), buffer);
      entries.push({
        key,
        segment,
        variant,
        file,
        source,
        sha256: sha256(buffer),
        dHash: perceptual,
        bytes: buffer.length,
        width: WIDTH,
        height: HEIGHT,
      });
      process.stdout.write(`stock ${entries.length}/69 ${key}\n`);
    }
  }

  if (entries.length !== 69) throw new Error(`Esperados 69 fallbacks; gerados ${entries.length}`);
  if (shaOwners.size !== 69 || hashOwners.size !== 69) {
    throw new Error("Fallbacks ainda contêm colisões SHA-256/dHash");
  }

  writeFileSync(
    MANIFEST,
    `${JSON.stringify({ version: 1, width: WIDTH, height: HEIGHT, entries }, null, 2)}\n`,
    "utf8"
  );
  console.log(`Fallbacks gerados: ${entries.length}`);
  console.log(`SHA-256 únicos: ${shaOwners.size}`);
  console.log(`dHash únicos: ${hashOwners.size}`);
  console.log(`Manifesto: ${path.relative(ROOT, MANIFEST)}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
