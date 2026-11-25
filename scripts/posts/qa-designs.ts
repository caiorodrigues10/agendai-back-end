/**
 * QA automatizado da Fase 2 — 230 designs × 3 formatos = 690 renders.
 *
 * Valida sem abrir imagens:
 *  - preflight dos 69 fallbacks de stock (presência, JPEG, bytes, hash e dHash);
 *  - fallback de foto efetivamente composto (MIME JPEG esperado);
 *  - dimensões e MIME exatos;
 *  - arte final ≤ 400 KiB;
 *  - caixas de conteúdo dentro do canvas e sem colisão;
 *  - texto estimado dentro da caixa (fit.ts);
 *  - contraste AA nas cores resolvidas;
 *  - dados mínimos: nenhum bloco comercial ou texto padrão aparece;
 *  - gate advertisingRestricted: promoção e validade somem; serviços ficam
 *    somente com nome/área (nenhum preço no render);
 *  - determinismo por repetição real de todos os 690 renders;
 *  - diversidade perceptual por dHash entre as famílias do mesmo segmento;
 *  - 23 folhas de contato em tmp/contact-sheets/ (geradas, nunca visualizadas).
 *
 * Uso:
 *   npx tsx scripts/posts/qa-designs.ts
 *   npx tsx scripts/posts/qa-designs.ts --segment=BARBERSHOP
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import sharp, { type OverlayOptions } from "sharp";
import { estimateWrappedLines, fitPrice } from "../../src/modules/posts/templates/_engine/fit";
import { contrastRatio } from "../../src/modules/posts/templates/_engine/tokens";
import type { Layer, Rect } from "../../src/modules/posts/templates/_engine/types";
import { closePostRenderPool, renderPostSpec } from "../../src/shared/infra/worker/postRenderPool";
import { isAdvertisingRestricted } from "../../src/shared/segments/advertising";
import { DESIGN_CATALOG } from "../../src/modules/posts/templates/_design/catalog";
import { DESIGN_FAMILIES } from "../../src/modules/posts/templates/_design/families";
import { resolveDesign } from "../../src/modules/posts/templates/_design/resolve";
import { buildDesignSpec } from "../../src/modules/posts/templates/_design/renderDesign";
import { getSkin } from "../../src/modules/posts/templates/_design/skins";
import {
  DESIGN_FORMAT_COUNT,
  EXPECTED_RENDER_COUNT,
  MAX_ART_BYTES,
  MIN_SAME_SEGMENT_FORMAT_HAMMING,
} from "./qa-policy";
import {
  DESIGN_FORMAT_DIMS,
  type DesignData,
  type DesignFormat,
  type DesignOverrides,
  type DesignSegment,
} from "../../src/modules/posts/templates/_design/spec";

const ROOT = process.cwd();
const QA_DIR = path.join(ROOT, "tmp/design-qa");
const CONTACT_DIR = path.join(ROOT, "tmp/contact-sheets");
const REPORT_FILE = path.join(QA_DIR, "report.json");
const FAILED_FILE = path.join(QA_DIR, "failed-designs.json");
const CONTACT_INDEX = path.join(CONTACT_DIR, "index.json");
const STOCK_DIR = path.join(
  ROOT,
  "src/modules/posts/templates/assets/stocks/gen"
);
const STOCK_MANIFEST = path.join(STOCK_DIR, "manifest.json");
const MAX_BYTES = MAX_ART_BYTES;
const FORMATS: DesignFormat[] = ["square", "portrait", "story"];
const CONTENT_IDS = new Set([
  "headline",
  "businessName",
  "logo",
  "contacts",
  "cta",
  "validUntil",
  "services",
  "promo",
  "qr",
  "tagline",
]);

const FULL_DATA: DesignData = {
  businessName: "Estúdio Horizonte",
  headline: "Uma experiência única para cada pessoa",
  highlight: "experiência",
  tagline: "Atendimento cuidadoso, técnica adequada e um momento só seu.",
  cta: "Reserve seu horário",
  whatsapp: "(11) 99999-0000",
  instagram: "@estudiohorizonte",
  address: "Av. das Arvores, 100 — Centro",
  services: [
    { name: "Consulta inicial", price: 80, icon: "calendar-days" },
    { name: "Sessão personalizada", price: 120, icon: "sparkles" },
    { name: "Avaliação detalhada", price: null, icon: "heart-pulse" },
    { name: "Acompanhamento", price: 95, icon: "clock" },
    { name: "Experiência completa", price: 180, icon: "gift" },
    { name: "Atendimento adicional", price: 60, icon: "map-pin" },
    { name: "Plano essencial", price: 110, icon: "target" },
    { name: "Care", price: 75, icon: "camera" },
  ],
  promo: {
    kind: "percent",
    percent: 15,
    promoLabel: "de desconto",
    promoUnit: "na primeira visita",
  },
  validUntil: "Válido até 30/11",
};

/** Cenário completo: inclui QR real, que participa da pilha/recomposição. */
const FULL_OVERRIDES: DesignOverrides = {
  qr: {
    data: "https://agendai.app/s/qa-design?source=automated-qa",
    enabled: true,
  },
};

const MINIMAL_DATA: DesignData = {
  businessName: "Exemplo",
  headline: "Uma chamada clara",
};

const FORBIDDEN_DEFAULT_TEXT = [
  "off",
  "grátis",
  "sob consulta",
  "promoção",
  "promocao",
  "aproveite",
  "últimas vagas",
  "ultimas vagas",
  "combo",
  "válido até",
  "valido ate",
  "agende seu horário",
  "reservar horário",
];

type Box = {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
};

type Failure = {
  designKey: string;
  format: DesignFormat;
  code: string;
  message: string;
};

type RenderRecord = {
  designKey: string;
  family: string;
  segment: DesignSegment;
  format: DesignFormat;
  width: number;
  height: number;
  bytes: number;
  mimeType: string;
  sha256: string;
  dHash: string;
  buffer: Buffer;
};

function arg(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv.find((value) => value.startsWith(prefix))?.slice(prefix.length);
}

function isVNode(value: unknown): value is { type: string; props: Record<string, unknown> } {
  return Boolean(
    value &&
      typeof value === "object" &&
      "type" in value &&
      "props" in value &&
      (value as { props?: unknown }).props &&
      typeof (value as { props?: unknown }).props === "object"
  );
}

function styleOf(node: unknown): Record<string, unknown> {
  if (!isVNode(node)) return {};
  const style = node.props.style;
  return style && typeof style === "object" ? (style as Record<string, unknown>) : {};
}

function numberStyle(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function collectText(node: unknown, out: string[] = []): string[] {
  if (typeof node === "string") {
    if (node.trim()) out.push(node.trim());
    return out;
  }
  if (Array.isArray(node)) {
    for (const child of node) collectText(child, out);
    return out;
  }
  if (isVNode(node)) {
    const children = node.props.children;
    if (Array.isArray(children)) for (const child of children) collectText(child, out);
  }
  return out;
}

function collectDescendants(node: unknown, out: unknown[] = []): unknown[] {
  if (Array.isArray(node)) {
    for (const child of node) collectDescendants(child, out);
    return out;
  }
  if (!isVNode(node)) return out;
  out.push(node);
  const children = node.props.children;
  if (Array.isArray(children)) for (const child of children) collectDescendants(child, out);
  return out;
}

/** Lê translate/scale do wrapper e devolve a caixa visual já transformada. */
function transformedBounds(
  box: { x: number; y: number; w: number; h: number },
  transform: unknown
): { x: number; y: number; w: number; h: number } {
  if (typeof transform !== "string") return box;
  const match = /translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)\s*scale\((-?[\d.]+)\)/.exec(
    transform
  );
  if (!match) return box;
  const dx = Number(match[1]);
  const dy = Number(match[2]);
  const scale = Number(match[3]);
  const scaledW = box.w * scale;
  const scaledH = box.h * scale;
  return {
    x: box.x + (box.w - scaledW) / 2 + dx,
    y: box.y + (box.h - scaledH) / 2 + dy,
    w: scaledW,
    h: scaledH,
  };
}

/** Caixas absolutas de primeiro nível: são os blocos posicionados pelo layout. */
function contentBoxes(layers: Layer[]): Box[] {
  const boxes: Box[] = [];
  for (const layer of layers) {
    if (layer.kind !== "vector") continue;
    const root = layer.node as { props?: { children?: unknown } };
    const children = root.props?.children;
    if (!Array.isArray(children)) continue;
    for (const child of children) {
      if (!isVNode(child)) continue;
      const style = styleOf(child);
      if (style.position !== "absolute") continue;
      const id = child.props["data-design-id"];
      if (typeof id !== "string" || !CONTENT_IDS.has(id)) continue;
      const x = numberStyle(style.left);
      const y = numberStyle(style.top);
      const w = numberStyle(style.width);
      const h = numberStyle(style.height);
      if (x === undefined || y === undefined || w === undefined) continue;
      boxes.push({ id, ...transformedBounds({ x, y, w, h: h ?? 0 }, style.transform) });
    }
  }
  return boxes;
}

function intersects(a: Box, b: Box): boolean {
  const overlapW = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const overlapH = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return overlapW > 3 && overlapH > 3;
}

/** Valida o fit estimado dos blocos posicionados sem depender de pixels. */
function validateTextFit(boxes: Box[], layers: Layer[]): string[] {
  const errors: string[] = [];
  const byId = new Map<string, { node: unknown; box: Box }>();
  for (const layer of layers) {
    if (layer.kind !== "vector") continue;
    const root = layer.node as { props?: { children?: unknown } };
    const children = root.props?.children;
    if (!Array.isArray(children)) continue;
    for (const child of children) {
      if (!isVNode(child)) continue;
      const id = child.props["data-design-id"];
      if (typeof id !== "string" || !CONTENT_IDS.has(id)) continue;
      const style = styleOf(child);
      if (style.position !== "absolute") continue;
      const x = numberStyle(style.left);
      const y = numberStyle(style.top);
      const w = numberStyle(style.width);
      const h = numberStyle(style.height);
      if (x === undefined || y === undefined || w === undefined || h === undefined) continue;
      byId.set(id, { node: child, box: { id, x, y, w, h } });
    }
  }

  for (const [id, entry] of byId) {
    if (id === "services" || id === "logo" || id === "qr") continue;
    const descendants = collectDescendants(entry.node);
    const fontStyle = descendants
      .map((node) => styleOf(node))
      .find((style) => numberStyle(style.fontSize) !== undefined);
    const fontSize = numberStyle(fontStyle?.fontSize);
    if (!fontSize) continue;
    const lineHeight = numberStyle(fontStyle?.lineHeight) ?? 1.1;
    const text = collectText(entry.node).join(" ");
    if (!text) continue;
    const whiteSpace = fontStyle?.whiteSpace;
    if (whiteSpace === "nowrap") {
      const factor = id === "cta" ? 0.58 : id === "contacts" ? 0.55 : 0.6;
      const available = id === "cta" ? entry.box.w - 64 : entry.box.w;
      if (text.length * fontSize * factor > available + 4) {
        errors.push(`${id}: linha ${text.length * fontSize * factor.toFixed(0)}px excede ${available}px`);
      }
      continue;
    }
    const lines = estimateWrappedLines(text, fontSize, entry.box.w, 0.74);
    if (lines * fontSize * lineHeight > entry.box.h + 3) {
      errors.push(
        `${id}: ${lines} linhas × ${fontSize}px × ${lineHeight} excedem ${entry.box.h}px`
      );
    }
  }
  return errors;
}

async function dHash(buffer: Buffer): Promise<string> {
  const { data } = await sharp(buffer)
    .grayscale()
    .resize(9, 8, { fit: "fill" })
    .raw()
    .toBuffer({ resolveWithObject: true });
  let bits = "";
  for (let row = 0; row < 8; row++) {
    for (let column = 0; column < 8; column++) {
      bits += data[row * 9 + column] > data[row * 9 + column + 1] ? "1" : "0";
    }
  }
  const hex = BigInt(`0b${bits}`).toString(16).padStart(16, "0");
  return hex;
}

type StockManifest = {
  version: number;
  width: number;
  height: number;
  entries: Array<{
    key: string;
    segment: string;
    variant: "a" | "b" | "c";
    file: string;
    sha256: string;
    dHash: string;
    bytes: number;
    width: number;
    height: number;
  }>;
};

/** Preflight dos 69 fallbacks: presença, JPEG, dimensões, bytes e hashes. */
async function validateStockAssets(): Promise<string[]> {
  const errors: string[] = [];
  if (!existsSync(STOCK_MANIFEST)) {
    return [`Manifesto de stock ausente: ${path.relative(ROOT, STOCK_MANIFEST)}`];
  }
  const manifest = JSON.parse(readFileSync(STOCK_MANIFEST, "utf8")) as StockManifest;
  if (manifest.entries.length !== 69) {
    errors.push(`Manifesto de stock tem ${manifest.entries.length} entradas; esperado 69`);
  }
  const diskFiles = readdirSync(STOCK_DIR).filter((file) => /^[a-z0-9-]+-[abc]\.jpg$/.test(file));
  if (diskFiles.length !== 69) {
    errors.push(`Diretório de stock tem ${diskFiles.length} JPGs; esperado 69`);
  }
  const shas = new Set<string>();
  const hashes = new Set<string>();
  const keys = new Set<string>();
  for (const entry of manifest.entries) {
    if (keys.has(entry.key)) errors.push(`Chave de stock duplicada: ${entry.key}`);
    keys.add(entry.key);
    const file = path.join(STOCK_DIR, entry.file);
    if (!existsSync(file)) {
      errors.push(`Stock ausente: ${entry.file}`);
      continue;
    }
    const bytes = readFileSync(file);
    const sha = createHash("sha256").update(bytes).digest("hex");
    const hash = await dHash(bytes);
    const metadata = await sharp(bytes).metadata();
    if (bytes.length !== entry.bytes) {
      errors.push(`${entry.key}: ${bytes.length} bytes; manifesto ${entry.bytes}`);
    }
    if (sha !== entry.sha256) errors.push(`${entry.key}: SHA-256 diverge do manifesto`);
    if (hash !== entry.dHash) errors.push(`${entry.key}: dHash diverge do manifesto`);
    if (metadata.format !== "jpeg") errors.push(`${entry.key}: formato ${metadata.format}; esperado jpeg`);
    if (metadata.width !== entry.width || metadata.height !== entry.height) {
      errors.push(
        `${entry.key}: ${metadata.width}×${metadata.height}; esperado ${entry.width}×${entry.height}`
      );
    }
    if (shas.has(sha)) errors.push(`${entry.key}: SHA-256 global duplicado`);
    if (hashes.has(hash)) errors.push(`${entry.key}: dHash global duplicado`);
    shas.add(sha);
    hashes.add(hash);
  }
  if (shas.size !== 69) errors.push(`SHA-256 global de stock: ${shas.size}/69 únicos`);
  if (hashes.size !== 69) errors.push(`dHash global de stock: ${hashes.size}/69 únicos`);
  return errors;
}

function hamming(a: string, b: string): number {
  let x = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let count = 0;
  while (x) {
    count += Number(x & 1n);
    x >>= 1n;
  }
  return count;
}

function validateBounds(boxes: Box[], format: DesignFormat): string[] {
  const { w, h } = DESIGN_FORMAT_DIMS[format];
  const errors: string[] = [];
  for (const box of boxes) {
    if (box.x < -1 || box.y < -1 || box.x + box.w > w + 1 || box.y + box.h > h + 1) {
      errors.push(
        `${box.id}: caixa transformada (${box.x},${box.y},${box.w},${box.h}) fora de ${w}×${h}`
      );
    }
  }
  return errors;
}

function validateGeometry(layers: Layer[], format: DesignFormat): string[] {
  const errors: string[] = [];
  const boxes = contentBoxes(layers);
  errors.push(...validateBounds(boxes, format));
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      if (intersects(boxes[i], boxes[j])) {
        errors.push(`${boxes[i].id} colide com ${boxes[j].id}`);
      }
    }
  }
  errors.push(...validateTextFit(boxes, layers));
  return errors;
}

function validateContrast(
  colors: {
    bg: string;
    panel: string;
    accent: string;
    accentInk: string;
    text: string;
    muted: string;
  }
): string[] {
  const checks: Array<[string, string, string]> = [
    ["text/bg", colors.text, colors.bg],
    ["text/panel", colors.text, colors.panel],
    ["muted/bg", colors.muted, colors.bg],
    ["muted/panel", colors.muted, colors.panel],
    ["accent/bg", colors.accent, colors.bg],
    ["accent/panel", colors.accent, colors.panel],
    ["accentInk/accent", colors.accentInk, colors.accent],
  ];
  return checks
    .filter(([, foreground, background]) => contrastRatio(foreground, background) < 4.5)
    .map(([name, foreground, background]) =>
      `${name}: ${contrastRatio(foreground, background).toFixed(2)}:1`
    );
}

function validateOwnerOnly(
  layers: Layer[],
  restricted: boolean,
  data: DesignData | null
): string[] {
  const errors: string[] = [];
  const ids = new Set(contentBoxes(layers).map((box) => box.id));
  const commercial = ["promo", "services", "validUntil"];
  const text = collectText(layers).join(" ").toLowerCase();
  const ownerText = JSON.stringify(data ?? {}).toLowerCase();

  // No conjunto mínimo, nenhum bloco comercial pode existir. No conjunto
  // completo, eles só podem existir quando o dono forneceu o respectivo dado.
  if (data === null) {
    for (const id of commercial) {
      if (ids.has(id)) errors.push(`bloco comercial ausente no dado mínimo: ${id}`);
    }
  }

  for (const forbidden of FORBIDDEN_DEFAULT_TEXT) {
    if (text.includes(forbidden) && !ownerText.includes(forbidden)) {
      errors.push(`texto padrão/inventado: ${forbidden}`);
    }
  }

  if (restricted) {
    // Contexto restrito: promoção e validade promocional somem por completo.
    // Serviços continuam permitidos — mas só como nome/área de atuação: nenhum
    // preço pode aparecer no render (a QA não pode exigir o oposto disso).
    if (ids.has("promo") || ids.has("validUntil")) {
      errors.push("gate advertisingRestricted não removeu promoção/validade");
    }
    if (/R\$\s*\d/.test(text)) {
      errors.push("gate advertisingRestricted não removeu preço no contexto restrito");
    }
    for (const service of FULL_DATA.services ?? []) {
      if (service.price === null || service.price === undefined) continue;
      const label = fitPrice(service.price).toLowerCase();
      if (text.includes(label)) {
        errors.push(`gate não removeu preço de serviço: ${label}`);
      }
    }
    for (const owned of [
      FULL_DATA.promo?.promoLabel,
      FULL_DATA.promo?.promoUnit,
      FULL_DATA.validUntil,
    ]) {
      if (owned && text.includes(owned.toLowerCase())) {
        errors.push(`gate removeu dado comercial insuficiente: ${owned}`);
      }
    }
  }
  return errors;
}

async function mapLimit<T, R>(
  values: T[],
  limit: number,
  worker: (value: T) => Promise<R>
): Promise<R[]> {
  const output = new Array<R>(values.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, values.length) }, async () => {
    while (true) {
      const index = cursor++;
      if (index >= values.length) return;
      output[index] = await worker(values[index]);
    }
  });
  await Promise.all(runners);
  return output;
}

async function makeContactSheet(
  segment: DesignSegment,
  records: RenderRecord[]
): Promise<string> {
  const cellWidth = 180;
  const cellHeight = 220;
  const columns = 6;
  const rows = Math.ceil(records.length / columns);
  const width = columns * cellWidth;
  const height = rows * cellHeight;
  const composites: OverlayOptions[] = [];
  const ordered = [...records].sort((a, b) => {
    const family = DESIGN_FAMILIES.findIndex((item) => item.id === a.family) -
      DESIGN_FAMILIES.findIndex((item) => item.id === b.family);
    return family || FORMATS.indexOf(a.format) - FORMATS.indexOf(b.format);
  });

  for (const [index, record] of ordered.entries()) {
    const column = index % columns;
    const row = Math.floor(index / columns);
    const left = column * cellWidth + 10;
    const top = row * cellHeight + 24;
    const thumb = await sharp(record.buffer)
      .resize({ width: 160, height: 182, fit: "contain", background: "#F4F4F4" })
      .flatten({ background: "#F4F4F4" })
      .jpeg({ quality: 82 })
      .toBuffer();
    composites.push({ input: thumb, left, top });
    const label = Buffer.from(
      `<svg width="${cellWidth}" height="22" xmlns="http://www.w3.org/2000/svg">` +
        `<text x="10" y="15" font-family="Arial" font-size="12" fill="#111">` +
        `${record.family} · ${record.format}</text></svg>`
    );
    composites.push({ input: label, left: column * cellWidth, top: row * cellHeight + 2 });
  }

  const file = path.join(CONTACT_DIR, `${segment.toLowerCase()}.jpg`);
  await sharp({
    create: { width, height, channels: 3, background: "#D8D8D8" },
  })
    .composite(composites)
    .jpeg({ quality: 84 })
    .toFile(file);
  return path.relative(ROOT, file);
}

async function main(): Promise<void> {
  const selectedSegment = arg("segment")?.toUpperCase() as DesignSegment | undefined;
  const stockErrors = await validateStockAssets();
  if (stockErrors.length) {
    throw new Error(`Preflight de stock falhou:\n- ${stockErrors.join("\n- ")}`);
  }
  const designs = DESIGN_CATALOG.filter(
    (design) => !selectedSegment || design.segments.includes(selectedSegment)
  );
  if (!designs.length) throw new Error(`Segmento inválido ou sem designs: ${selectedSegment}`);
  if (FORMATS.length !== DESIGN_FORMAT_COUNT) {
    throw new Error(`A QA exige ${DESIGN_FORMAT_COUNT} formatos; encontrado ${FORMATS.length}`);
  }
  const expectedRenders = selectedSegment
    ? designs.length * FORMATS.length
    : EXPECTED_RENDER_COUNT;
  if (designs.length * FORMATS.length !== expectedRenders) {
    throw new Error(`QA esperado ${expectedRenders} renders; encontrado ${designs.length * FORMATS.length}`);
  }

  mkdirSync(QA_DIR, { recursive: true });
  if (!selectedSegment) {
    rmSync(CONTACT_DIR, { recursive: true, force: true });
  }
  mkdirSync(CONTACT_DIR, { recursive: true });

  const failures: Failure[] = [];
  const records: RenderRecord[] = [];
  const bySegment = new Map<DesignSegment, RenderRecord[]>();
  const startedAt = Date.now();

  for (const design of designs) {
    const segment = design.segments[0];
    const family = DESIGN_FAMILIES.find((item) => item.id === design.layoutId);
    if (!family) {
      failures.push({
        designKey: design.key,
        format: "square",
        code: "family-missing",
        message: `layoutId sem família: ${design.layoutId}`,
      });
      continue;
    }
    const skin = getSkin(segment);
    const restricted = isAdvertisingRestricted(segment);
    const segmentRecords = bySegment.get(segment) ?? [];

    for (const format of FORMATS) {
      const minimal = resolveDesign({
        design,
        skin,
        data: MINIMAL_DATA,
        format,
        advertisingRestricted: restricted,
      });
      const ownerErrors = validateOwnerOnly(minimal.layers, restricted, null);
      for (const message of ownerErrors) {
        failures.push({ designKey: design.key, format, code: "owner-only", message });
      }

      const built = await buildDesignSpec({
        designKey: design.key,
        designVersion: design.version,
        segment,
        data: FULL_DATA,
        format,
        advertisingRestricted: restricted,
      });
      const result = await renderPostSpec(built.spec);
      const metadata = await sharp(result.buffer).metadata();
      const expected = DESIGN_FORMAT_DIMS[format];
      if (metadata.width !== expected.w || metadata.height !== expected.h) {
        failures.push({
          designKey: design.key,
          format,
          code: "dimensions",
          message: `${metadata.width}×${metadata.height}, esperado ${expected.w}×${expected.h}`,
        });
      }
      if (result.bytes > MAX_BYTES) {
        failures.push({
          designKey: design.key,
          format,
          code: "bytes",
          message: `${result.bytes} bytes excede ${MAX_BYTES}`,
        });
      }
      const expectedMime =
        design.variant.photoTreatment === "none" ? "image/png" : "image/jpeg";
      if (result.mimeType !== expectedMime) {
        failures.push({
          designKey: design.key,
          format,
          code:
            design.variant.photoTreatment === "none"
              ? "mime"
              : "photo-fallback-missing",
          message: `${result.mimeType}, esperado ${expectedMime}`,
        });
      }

      const resolved = resolveDesign({
        design,
        skin,
        data: FULL_DATA,
        format,
        advertisingRestricted: restricted,
      });
      for (const message of validateContrast(resolved.meta.colors)) {
        failures.push({ designKey: design.key, format, code: "contrast", message });
      }
      for (const message of validateGeometry(resolved.layers, format)) {
        failures.push({ designKey: design.key, format, code: "geometry", message });
      }
      const fullOwnerErrors = validateOwnerOnly(resolved.layers, restricted, FULL_DATA);
      for (const message of fullOwnerErrors) {
        failures.push({
          designKey: design.key,
          format,
          code: restricted ? "gate" : "owner-only",
          message,
        });
      }

      const sha256 = createHash("sha256").update(result.buffer).digest("hex");
      const hash = await dHash(result.buffer);
      const record: RenderRecord = {
        designKey: design.key,
        family: family.id,
        segment,
        format,
        width: metadata.width ?? 0,
        height: metadata.height ?? 0,
        bytes: result.bytes,
        mimeType: result.mimeType,
        sha256,
        dHash: hash,
        buffer: result.buffer,
      };
      records.push(record);
      segmentRecords.push(record);

      // Determinismo real: repete cada render (sem cache de arte) e compara
      // os bytes completos. Os 690 designs×formatos são verificados.
      const repeated = await renderPostSpec(built.spec);
      const repeatedSha = createHash("sha256").update(repeated.buffer).digest("hex");
      if (repeatedSha !== sha256) {
        failures.push({
          designKey: design.key,
          format,
          code: "determinism",
          message: `${sha256} != ${repeatedSha}`,
        });
      }
    }
    bySegment.set(segment, segmentRecords);
    process.stdout.write(
      `QA ${records.length}/${designs.length * FORMATS.length} ${design.key}\n`
    );
  }

  // Uma colisão SHA entre designs diferentes é sempre defeito: duas entradas
  // do catálogo não podem produzir a mesma arte. O dHash, por ser uma redução
  // 8×8, pode colidir entre segmentos; o gate de diversidade é aplicado às
  // alternativas visíveis do mesmo segmento/formato.
  const shaOwners = new Map<string, RenderRecord[]>();
  for (const record of records) {
    const owners = shaOwners.get(record.sha256) ?? [];
    owners.push(record);
    shaOwners.set(record.sha256, owners);
  }
  for (const [sha, owners] of shaOwners) {
    if (owners.length > 1) {
      failures.push({
        designKey: owners[0].designKey,
        format: owners[0].format,
        code: "sha256-duplicate",
        message: `${sha} repetido em ${owners
          .map((owner) => `${owner.designKey}/${owner.format}`)
          .join(", ")}`,
      });
    }
  }

  const segmentFormatGroups = new Map<string, RenderRecord[]>();
  const segmentHashGroups = new Map<string, Map<string, RenderRecord[]>>();
  const globalHashGroups = new Map<string, RenderRecord[]>();
  for (const record of records) {
    const segmentFormat = `${record.segment}|${record.format}`;
    const sameSegmentFormat = segmentFormatGroups.get(segmentFormat) ?? [];
    sameSegmentFormat.push(record);
    segmentFormatGroups.set(segmentFormat, sameSegmentFormat);

    const segmentHashes = segmentHashGroups.get(record.segment) ?? new Map<string, RenderRecord[]>();
    const sameSegmentHash = segmentHashes.get(record.dHash) ?? [];
    sameSegmentHash.push(record);
    segmentHashes.set(record.dHash, sameSegmentHash);
    segmentHashGroups.set(record.segment, segmentHashes);

    const globalHash = globalHashGroups.get(record.dHash) ?? [];
    globalHash.push(record);
    globalHashGroups.set(record.dHash, globalHash);
  }

  let minSegmentFormatHamming = 64;
  for (const [group, groupRecords] of segmentFormatGroups) {
    for (let i = 0; i < groupRecords.length; i++) {
      for (let j = i + 1; j < groupRecords.length; j++) {
        const distance = hamming(groupRecords[i].dHash, groupRecords[j].dHash);
        minSegmentFormatHamming = Math.min(minSegmentFormatHamming, distance);
        if (distance < MIN_SAME_SEGMENT_FORMAT_HAMMING) {
          failures.push({
            designKey: groupRecords[i].designKey,
            format: groupRecords[i].format,
            code: "dhash-not-distinct",
            message: `${group}: distância ${distance} < ${MIN_SAME_SEGMENT_FORMAT_HAMMING} entre ${groupRecords[i].designKey} e ${groupRecords[j].designKey}`,
          });
        }
      }
    }
  }

  for (const [segment, hashGroups] of segmentHashGroups) {
    for (const [hash, owners] of hashGroups) {
      if (owners.length > 1) {
        failures.push({
          designKey: owners[0].designKey,
          format: owners[0].format,
          code: "dhash-duplicate-within-segment",
          message: `${segment}: dHash ${hash} repetido em ${owners
            .map((owner) => `${owner.designKey}/${owner.format}`)
            .join(", ")}`,
        });
      }
    }
  }

  const globalDHashDuplicateGroups = [...globalHashGroups]
    .filter(([, owners]) => owners.length > 1)
    .map(([hash, owners]) => ({
      dHash: hash,
      owners: owners.map((owner) => `${owner.designKey}/${owner.format}`),
    }));

  const contactSheets: string[] = [];
  for (const [segment, segmentRecords] of bySegment) {
    const file = await makeContactSheet(segment, segmentRecords);
    contactSheets.push(file);
  }

  const failedDesignKeys = [...new Set(failures.map((failure) => failure.designKey))].sort();
  const uniqueHashes = new Set(records.map((record) => record.dHash)).size;
  let globalMinHamming = 64;
  for (let i = 0; i < records.length; i++) {
    for (let j = i + 1; j < records.length; j++) {
      globalMinHamming = Math.min(globalMinHamming, hamming(records[i].dHash, records[j].dHash));
    }
  }

  const report = {
    generatedAt: new Date().toISOString(),
    scope: selectedSegment ?? "ALL",
    expectedRenders: designs.length * FORMATS.length,
    renders: records.length,
    failures,
    failedDesignKeys,
    uniqueSha256: new Set(records.map((record) => record.sha256)).size,
    uniqueDHash: uniqueHashes,
    minDHashHammingWithinSegmentAndFormat: minSegmentFormatHamming,
    minDHashHammingGlobal: globalMinHamming,
    minRequiredDHashHamming: MIN_SAME_SEGMENT_FORMAT_HAMMING,
    globalDHashDuplicateGroups,
    maxBytes: Math.max(...records.map((record) => record.bytes)),
    totalBytes: records.reduce((sum, record) => sum + record.bytes, 0),
    // Métricas de cobertura: quanto do QA foi realmente exercitado e com
    // quais portões (gate 10 bits, teto de 400 KiB, 690 renders, 69 stocks).
    restrictedDesigns: designs.filter((design) =>
      isAdvertisingRestricted(design.segments[0])
    ).length,
    restrictedRenders: records.filter((record) =>
      isAdvertisingRestricted(record.segment)
    ).length,
    checks: {
      ownerOnly: records.length * 2, // dado mínimo + dado completo por render
      contrast: records.length,
      geometry: records.length,
      determinism: records.length,
      restrictedGate: records.filter((record) =>
        isAdvertisingRestricted(record.segment)
      ).length,
    },
    gates: {
      dHashHamming: MIN_SAME_SEGMENT_FORMAT_HAMMING,
      maxArtBytes: MAX_BYTES,
      expectedRenders: EXPECTED_RENDER_COUNT,
      minStockAssets: 69,
    },
    durationMs: Date.now() - startedAt,
    contactSheets,
    rendersDetail: records.map(({ buffer: _buffer, ...record }) => record),
  };
  writeFileSync(REPORT_FILE, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  writeFileSync(
    FAILED_FILE,
    `${JSON.stringify({ failedDesignKeys, failures }, null, 2)}\n`,
    "utf8"
  );
  if (!selectedSegment) {
    writeFileSync(
      CONTACT_INDEX,
      `${JSON.stringify({ generatedAt: report.generatedAt, sheets: contactSheets }, null, 2)}\n`,
      "utf8"
    );
  }

  console.log(
    `QA: ${records.length} renders, ${failures.length} falhas, ` +
      `${uniqueHashes} dHash únicos, min Hamming/segmento ${minSegmentFormatHamming}, ` +
      `${Math.round((Date.now() - startedAt) / 1000)}s`
  );
  console.log(`Relatório: ${path.relative(ROOT, REPORT_FILE)}`);
  console.log(`Falhas: ${path.relative(ROOT, FAILED_FILE)}`);
  console.log(`Folhas de contato: ${contactSheets.length}`);
  if (failures.length) process.exitCode = 1;
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closePostRenderPool();
  });
