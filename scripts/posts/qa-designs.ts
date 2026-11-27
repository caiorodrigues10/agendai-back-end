/**
 * QA automatizado do lote A — 322 designs × 3 formatos = 966 renders
 * completos + 966 renders realistas (4 serviços e 1 promoção quando permitido).
 *
 * Valida sem revisão visual automática:
 *  - preflight dos 69 fallbacks de stock (presência, JPEG, bytes, SHA-256, manifesto v2 e mosaico);
 *  - fallback de foto efetivamente composto (MIME JPEG esperado);
 *  - dimensões e MIME exatos;
 *  - arte final ≤ 400 KiB;
 *  - caixas de conteúdo dentro do canvas e sem colisão;
 *  - texto estimado dentro da caixa (fit.ts);
 *  - contraste AA nas cores resolvidas;
 *  - dados mínimos: nenhum bloco comercial ou texto padrão aparece;
 *  - gate advertisingRestricted: promoção e validade somem; serviços ficam
 *    somente com nome/área (nenhum preço no render);
 *  - determinismo por repetição real de todos os 966 renders;
 *  - 966 renders realistas com 4 serviços e gate de publicidade real;
 *  - área vertical sem conteúdo nos dois perfis, com alerta editorial quando
 *    a folga do teto for menor que 3 pontos percentuais;
 *  - gate perceptual dHash de 10 bits nos dois perfis dentro do mesmo
 *    segmento/formato;
 *  - no máximo 8 folhas de contato do lote A em tmp/review-pack-A/ com os
 *    perfis completo e realista (geradas para revisão humana, sem aprovação
 *    automática).
 *
 * Uso:
 *   npx tsx scripts/posts/qa-designs.ts
 *   npx tsx scripts/posts/qa-designs.ts --segment=BARBERSHOP
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import sharp, { type OverlayOptions } from "sharp";
import { estimateWrappedLines, fitPrice } from "../../src/modules/posts/templates/_engine/fit";
import { contrastRatio } from "../../src/modules/posts/templates/_engine/tokens";
import type { Layer, Rect } from "../../src/modules/posts/templates/_engine/types";
import { closePostRenderPool, renderPostSpec } from "../../src/shared/infra/worker/postRenderPool";
import { isAdvertisingRestricted } from "../../src/shared/segments/advertising";
import {
  buildCatalogCandidate,
  catalogCandidateFingerprint,
  catalogCandidateInventory,
} from "../../src/modules/posts/templates/_design/catalogPlan";
import {
  DESIGN_FAMILIES,
  PHASE_A_DESIGN_FAMILY_IDS,
} from "../../src/modules/posts/templates/_design/families";
import { resolveDesign } from "../../src/modules/posts/templates/_design/resolve";
import { buildDesignSpecFromDesign } from "../../src/modules/posts/templates/_design/renderDesign";
import { getSkin } from "../../src/modules/posts/templates/_design/skins";
import {
  DESIGN_FORMAT_COUNT,
  EMPTY_AREA_PROFILE,
  EMPTY_AREA_PROFILE_IDS,
  EMPTY_AREA_WARNING_SLACK_PERCENTAGE_POINTS,
  EXPECTED_LEGACY_RENDER_COUNT,
  EXPECTED_PHASE_A_RENDER_COUNT,
  EXPECTED_RENDER_COUNT,
  LEGACY_QA_REPORT_VERSION,
  FULL_EMPTY_AREA_PROFILE,
  FULL_RESTRICTED_EMPTY_AREA_PROFILE,
  MAX_ART_BYTES,
  MAX_EMPTY_AREA_RATIO_BY_FORMAT,
  MIN_SAME_SEGMENT_FORMAT_HAMMING,
  QA_REPORT_VERSION,
  RESTRICTED_EMPTY_AREA_PROFILE,
  type DesignFormatKey,
} from "./qa-policy";
import {
  DESIGN_FORMAT_DIMS,
  DESIGN_SEGMENTS,
  type DesignData,
  type DesignFormat,
  type DesignOverrides,
  type DesignSegment,
} from "../../src/modules/posts/templates/_design/spec";
import {
  STOCK_MOSAIC_LUMINANCE_THRESHOLD,
  STOCK_MOSAIC_MAX_NEIGHBOR_RATIO,
  validateStockDirectory,
} from "./stock-assets";
import {
  assessEmptyAreaRatio,
  contentBoxes,
  emptyAreaRatio,
  type ContentBox,
} from "./qa-metrics";
import {
  compareLegacyBaseline,
  LEGACY_BASELINE_FIXTURE,
  LEGACY_BASELINE_SOURCE_REPORT_SHA256,
  LEGACY_BASELINE_TUPLE_SHA256,
} from "../../src/modules/posts/templates/_design/qa/design-baseline";
import { computeRenderImplementationFingerprint } from "../../src/modules/posts/templates/_design/qa/renderFingerprint";

// A validação longa não deve reprovar por um worker lento momentâneo. O
// timeout padrão do produto continua 15 s; somente o QA usa 120 s e ainda
// repete até duas vezes um render que falhou por timeout.
process.env.POST_RENDER_TIMEOUT_MS ??= "120000";

const ROOT = process.cwd();
const QA_DIR = path.join(ROOT, "tmp/design-qa");
const REVIEW_PACK_DIR = path.join(ROOT, "tmp/review-pack-A");
const REPORT_FILE = path.join(QA_DIR, "report.json");
const FAILED_FILE = path.join(QA_DIR, "failed-designs.json");
const REVIEW_INDEX = path.join(REVIEW_PACK_DIR, "index.json");
const STOCK_DIR = path.join(
  ROOT,
  "src/modules/posts/templates/assets/stocks/gen"
);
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
const SPARSE_STORY_FAMILIES = new Set(["poster-promo", "vale-presente", "neon-vidro"]);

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

/**
 * Perfil realista: quatro serviços e uma promoção, como uma agenda comercial
 * comum. Ele gera um segundo conjunto de 966 renders para validar a arte
 * esparsea sem alterar a contagem canônica do perfil completo.
 */
const REALISTIC_DATA: DesignData = {
  businessName: "Estúdio Horizonte",
  headline: "Cuidados pensados para o seu momento",
  highlight: "cuidados",
  tagline: "Agende com antecedência e receba um atendimento individual.",
  cta: "Reserve seu horário",
  whatsapp: "(11) 99999-0000",
  instagram: "@estudiohorizonte",
  address: "Av. das Arvores, 100 — Centro",
  services: [
    { name: "Consulta inicial", price: 80, icon: "calendar-days" },
    { name: "Sessão personalizada", price: 120, icon: "sparkles" },
    { name: "Avaliação detalhada", price: null, icon: "heart-pulse" },
    { name: "Acompanhamento", price: 95, icon: "clock" },
  ],
  promo: {
    kind: "percent",
    percent: 15,
    promoLabel: "de desconto",
    promoUnit: "na primeira visita",
  },
  validUntil: "Válido até 30/11",
};

function dataWithServiceCount(count: number): DesignData {
  return {
    ...FULL_DATA,
    services: FULL_DATA.services?.slice(0, count) ?? [],
  };
}

/** O perfil realista mantém exatamente quatro serviços e uma promoção. */
if (REALISTIC_DATA.services?.length !== 4 || !REALISTIC_DATA.promo) {
  throw new Error("Perfil realista deve conter exatamente 4 serviços e 1 promoção");
}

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

type Box = ContentBox;

type Failure = {
  designKey: string;
  format: DesignFormat;
  code: string;
  message: string;
};

type IssueProfile =
  | "minimal"
  | "full"
  | "realistic"
  | "service-capacity"
  | "optional-photo";

type EmptyAreaWarning = {
  code: "empty-area-slack";
  designKey: string;
  segment: DesignSegment;
  family: string;
  format: DesignFormat;
  profile: "full" | "realistic";
  profileDescription: string;
  advertisingRestricted: boolean;
  emptyAreaRatio: number;
  limitRatio: number;
  slackPercentagePoints: number;
};

type LegacyCohortWarning = {
  code: "legacy-cohort";
  designKey: string;
  segment: DesignSegment;
  family: string;
  format: DesignFormat;
  profile: IssueProfile;
  originalCode: string;
  message: string;
};

type QaWarning = EmptyAreaWarning | LegacyCohortWarning;

type RenderRecord = {
  designKey: string;
  designVersion: number;
  family: string;
  segment: DesignSegment;
  format: DesignFormat;
  profile: "full" | "realistic";
  width: number;
  height: number;
  bytes: number;
  mimeType: string;
  sha256: string;
  dHash: string;
  emptyAreaRatio: number;
  buffer: Buffer;
};

type ServiceCapacityDetail = {
  designKey: string;
  designVersion: number;
  family: string;
  segment: DesignSegment;
  format: DesignFormat;
  requestedServices: number;
  renderedServices: number;
  hasServicesBox: boolean;
  geometryValid: boolean;
};

type OptionalPhotoDetail = {
  designKey: string;
  designVersion: number;
  family: string;
  segment: DesignSegment;
  format: DesignFormat;
  photoApplied: boolean;
  width: number;
  height: number;
  bytes: number;
  mimeType: string;
  sha256: string;
  geometryValid: boolean;
};

function expectedMimeType(
  photoTreatment: string,
  ownerPhotoPresent = false,
): "image/png" | "image/jpeg" {
  if (photoTreatment === "none") return "image/png";
  if (photoTreatment === "optional" && !ownerPhotoPresent) return "image/png";
  return "image/jpeg";
}

async function renderPostSpecWithRetry(
  spec: Parameters<typeof renderPostSpec>[0],
): Promise<Awaited<ReturnType<typeof renderPostSpec>>> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      return await renderPostSpec(spec);
    } catch (error) {
      lastError = error;
      const code =
        error && typeof error === "object" && "code" in error
          ? (error as { code?: unknown }).code
          : undefined;
      if (code !== "POST_RENDER_TIMEOUT" || attempt === 3) throw error;
      await new Promise<void>((resolve) => setTimeout(resolve, 250 * attempt));
    }
  }
  throw lastError;
}

/** Foto técnica procedural para exercitar a opcionalidade sem asset externo. */
async function proceduralOwnerPhotoDataUrl(): Promise<string> {
  const buffer = await sharp({
    create: {
      width: 96,
      height: 96,
      channels: 3,
      background: { r: 92, g: 58, b: 148 },
    },
  })
    .png()
    .toBuffer();
  return `data:image/png;base64,${buffer.toString("base64")}`;
}

function arg(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv.find((value) => value.startsWith(prefix))?.slice(prefix.length);
}

type DesignVNode = { type: string; props: Record<string, unknown> };

function isVNode(value: unknown): value is DesignVNode {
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

function collectDescendants(node: unknown, out: DesignVNode[] = []): DesignVNode[] {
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
      const estimatedWidth = text.length * fontSize * factor;
      if (estimatedWidth > available + 4) {
        errors.push(`${id}: linha ${estimatedWidth.toFixed(0)}px excede ${available}px`);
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

/** Encontra o nó de primeiro nível de um bloco de conteúdo. */
function contentNode(layers: Layer[], id: string): unknown {
  for (const layer of layers) {
    if (layer.kind !== "vector") continue;
    const children = (layer.node as { props?: { children?: unknown } }).props?.children;
    if (!Array.isArray(children)) continue;
    for (const child of children) {
      if (!isVNode(child)) continue;
      if (child.props["data-design-id"] === id) return child;
    }
  }
  return undefined;
}

/**
 * Conta as linhas efetivamente presente na lista de serviços.
 *
 * A primitiva cria uma lista flex-column cuja altura é `count × rowHeight` e
 * cujos filhos diretos são exatamente as linhas renderizadas. A contagem é
 * estrutural; não depende de abrir a imagem nem de inferir texto truncado.
 */
function renderedServiceCount(layers: Layer[]): number {
  const node = contentNode(layers, "services");
  if (!node) return 0;
  const candidates = collectDescendants(node)
    .map((entry) => ({ entry, style: styleOf(entry) }))
    .filter(
      ({ style }) =>
        style.display === "flex" &&
        style.flexDirection === "column" &&
        numberStyle(style.height) !== undefined,
    )
    .map(({ entry }) =>
      Array.isArray(entry.props.children) ? entry.props.children.length : 0,
    );
  return Math.max(0, ...candidates);
}

/**
 * Gate específico das três famílias que adapts para story com 1–4 serviços.
 * No perfil realista (4 serviços), a lista precisa ter linhas altas, fonte
 * grande e ícone proporcional; uma lista minúscula reprova.
 */
function validateSparseStoryServices(layers: Layer[], format: DesignFormat): string[] {
  if (format !== "story") return [];
  const errors: string[] = [];
  const box = contentBoxes(layers).find((entry) => entry.id === "services");
  const node = contentNode(layers, "services");
  if (!box || !node) return ["services: bloco ausente no perfil realista"];

  const descendants = collectDescendants(node);
  const fontSizes = descendants
    .map((entry) => numberStyle(styleOf(entry).fontSize))
    .filter((value): value is number => value !== undefined);
  const iconSizes = descendants
    .filter((entry) => entry.type === "svg")
    .map((entry) => {
      const width = entry.props.width;
      return typeof width === "number" && Number.isFinite(width) ? width : undefined;
    })
    .filter((value): value is number => value !== undefined);

  // 4 linhas × 140 px + 56 px de painel; fonte efetiva >= 30 px; ícone >= 34 px.
  if (box.h < 616) errors.push(`services: altura ${box.h}px; esperado ao menos 616px`);
  if (!fontSizes.some((size) => size >= 30)) {
    errors.push("services: fonte menor que 30px no perfil realista de story");
  }
  if (!iconSizes.some((size) => size >= 34)) {
    errors.push("services: ícone menor que 34px no perfil realista de story");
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

type StockPreflight = {
  errors: string[];
  maxMosaicRatio: number;
  averageMosaicRatio: number;
};

/**
 * Preflight dos 69 fallbacks: presença, JPEG, dimensões, bytes, SHA-256,
 * manifesto e detector de mosaico. A validacao e fail-closed e deriva o
 * manifesto esperado dos bytes presentes.
 */
async function validateStockAssets(): Promise<StockPreflight> {
  const result = await validateStockDirectory(STOCK_DIR, { manifestRequired: true });
  return {
    errors: [...result.errors, ...result.manifestErrors],
    maxMosaicRatio: result.mosaic?.maxRatio ?? 0,
    averageMosaicRatio: result.mosaic?.averageRatio ?? 0,
  };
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
  records: RenderRecord[],
  file: string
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
    return (
      family ||
      FORMATS.indexOf(a.format) - FORMATS.indexOf(b.format) ||
      a.profile.localeCompare(b.profile)
    );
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
        `<text x="10" y="15" font-family="Arial" font-size="10" fill="#111">` +
        `${record.segment} · ${record.family} · ${record.format} · ${record.profile === "realistic" ? "real" : "full"}</text></svg>`
    );
    composites.push({ input: label, left: column * cellWidth, top: row * cellHeight + 2 });
  }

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
  const reportFile = selectedSegment
    ? path.join(QA_DIR, "reports", selectedSegment, "report.json")
    : REPORT_FILE;
  const failedFile = selectedSegment
    ? path.join(QA_DIR, "reports", selectedSegment, "failed-designs.json")
    : FAILED_FILE;
  const stockPreflight = await validateStockAssets();
  if (stockPreflight.errors.length) {
    throw new Error(`Preflight de stock falhou:\n- ${stockPreflight.errors.join("\n- ")}`);
  }
  const candidate = buildCatalogCandidate().map((design) => ({
    ...design,
    status: "draft" as const,
  }));
  const designs = candidate.filter(
    (design) => !selectedSegment || design.segments.includes(selectedSegment)
  );
  if (!designs.length) throw new Error(`Segmento inválido ou sem designs: ${selectedSegment}`);
  // Relatórios parciais descrevem somente o segmento executado. O catálogo
  // público continua rejeitando escopo parcial, mas o artefato parcial deixa
  // de fingir que cobriu os 322 designs.
  const candidateFingerprint = catalogCandidateFingerprint(designs);
  const candidateInventory = catalogCandidateInventory(designs);
  const inventoryFingerprint = createHash("sha256")
    .update(JSON.stringify(candidateInventory))
    .digest("hex");
  const renderImplementation = computeRenderImplementationFingerprint(ROOT);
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
  mkdirSync(path.dirname(reportFile), { recursive: true });
  mkdirSync(path.dirname(failedFile), { recursive: true });
  mkdirSync(REVIEW_PACK_DIR, { recursive: true });

  const failures: Failure[] = [];
  const records: RenderRecord[] = [];
  const realisticRecords: RenderRecord[] = [];
  const bySegment = new Map<DesignSegment, RenderRecord[]>();
  const realisticBySegment = new Map<DesignSegment, RenderRecord[]>();
  const maxEmptyAreaByProfile: Record<
    (typeof EMPTY_AREA_PROFILE_IDS)[number],
    Record<DesignFormatKey, number>
  > = {
    full: { square: 0, portrait: 0, story: 0 },
    realistic: { square: 0, portrait: 0, story: 0 },
  };
  const referenceEmptyAreaByProfile: Record<
    (typeof EMPTY_AREA_PROFILE_IDS)[number],
    Record<DesignFormatKey, number>
  > = {
    full: { square: 0, portrait: 0, story: 0 },
    realistic: { square: 0, portrait: 0, story: 0 },
  };
  const warnings: QaWarning[] = [];
  const serviceCapacityDetail: ServiceCapacityDetail[] = [];
  const optionalPhotoDetail: OptionalPhotoDetail[] = [];
  const referenceFamilies = new Set(["ouro-escuro", "foto-cheia-cartao"]);
  const startedAt = Date.now();
  const ownerPhotoDataUrl = await proceduralOwnerPhotoDataUrl();

  const addCohortIssue = (
    designKey: string,
    segment: DesignSegment,
    family: string,
    format: DesignFormat,
    profile: IssueProfile,
    code: string,
    message: string,
  ): void => {
    if (PHASE_A_DESIGN_FAMILY_IDS.includes(family)) {
      failures.push({ designKey, format, code, message });
      return;
    }
    warnings.push({
      code: "legacy-cohort",
      designKey,
      segment,
      family,
      format,
      profile,
      originalCode: code,
      message,
    });
  };

  const addPairIssue = (
    owners: RenderRecord[],
    profile: IssueProfile,
    code: string,
    message: string,
  ): void => {
    // Cada owner recebe o desfecho do próprio cohort: uma colisão nova↔legado
    // reprova somente a família nova; uma colisão legada↔legada vira warning
    // para todos os envolvidos. O diagnóstico conserva a lista completa.
    for (const owner of owners) {
      addCohortIssue(
        owner.designKey,
        owner.segment,
        owner.family,
        owner.format,
        profile,
        code,
        message,
      );
    }
  };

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
    const realisticSegmentRecords = realisticBySegment.get(segment) ?? [];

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
        addCohortIssue(
          design.key,
          segment,
          family.id,
          format,
          "minimal",
          "owner-only",
          message,
        );
      }

      const built = await buildDesignSpecFromDesign(design, {
        designKey: design.key,
        designVersion: design.version,
        segment,
        data: FULL_DATA,
        overrides: FULL_OVERRIDES,
        format,
        advertisingRestricted: restricted,
      });
      const result = await renderPostSpecWithRetry(built.spec);
      const metadata = await sharp(result.buffer).metadata();
      const expected = DESIGN_FORMAT_DIMS[format];
      if (metadata.width !== expected.w || metadata.height !== expected.h) {
        addCohortIssue(
          design.key,
          segment,
          family.id,
          format,
          "full",
          "dimensions",
          `${metadata.width}×${metadata.height}, esperado ${expected.w}×${expected.h}`,
        );
      }
      if (result.bytes > MAX_BYTES) {
        addCohortIssue(
          design.key,
          segment,
          family.id,
          format,
          "full",
          "bytes",
          `${result.bytes} bytes excede ${MAX_BYTES}`,
        );
      }
      const expectedMime = expectedMimeType(design.variant.photoTreatment);
      if (result.mimeType !== expectedMime) {
        addCohortIssue(
          design.key,
          segment,
          family.id,
          format,
          "full",
          expectedMime === "image/png" ? "mime" : "photo-fallback-missing",
          `${result.mimeType}, esperado ${expectedMime}`,
        );
      }

      const resolved = resolveDesign({
        design,
        skin,
        data: FULL_DATA,
        overrides: FULL_OVERRIDES,
        format,
        advertisingRestricted: restricted,
      });
      for (const message of validateContrast(resolved.meta.colors)) {
        addCohortIssue(
          design.key,
          segment,
          family.id,
          format,
          "full",
          "contrast",
          message,
        );
      }
      for (const message of validateGeometry(resolved.layers, format)) {
        addCohortIssue(
          design.key,
          segment,
          family.id,
          format,
          "full",
          "geometry",
          message,
        );
      }
      const fullOwnerErrors = validateOwnerOnly(resolved.layers, restricted, FULL_DATA);
      for (const message of fullOwnerErrors) {
        addCohortIssue(
          design.key,
          segment,
          family.id,
          format,
          "full",
          restricted ? "gate" : "owner-only",
          message,
        );
      }

      // Perfil realista adicional: quatro serviços e uma promoção. Cada
      // contexto também é renderizado para validar dimensões, MIME, geometria,
      // contraste e ocupação vertical da arte esparsea. Em segmentos
      // restritos, o próprio gate remove promoção, validade e preços: o perfil
      // mede então a composição que pode realmente ser publicada.
      const realistic = resolveDesign({
        design,
        skin,
        data: REALISTIC_DATA,
        format,
        advertisingRestricted: restricted,
      });
      const realisticBuilt = await buildDesignSpecFromDesign(design, {
        designKey: design.key,
        designVersion: design.version,
        segment,
        data: REALISTIC_DATA,
        format,
        advertisingRestricted: restricted,
      });
      const realisticResult = await renderPostSpecWithRetry(realisticBuilt.spec);
      const realisticMetadata = await sharp(realisticResult.buffer).metadata();
      if (
        realisticMetadata.width !== DESIGN_FORMAT_DIMS[format].w ||
        realisticMetadata.height !== DESIGN_FORMAT_DIMS[format].h
      ) {
        addCohortIssue(
          design.key,
          segment,
          family.id,
          format,
          "realistic",
          "realistic-dimensions",
          `${realisticMetadata.width}×${realisticMetadata.height}; esperado ${DESIGN_FORMAT_DIMS[format].w}×${DESIGN_FORMAT_DIMS[format].h}`,
        );
      }
      if (realisticResult.bytes > MAX_BYTES) {
        addCohortIssue(
          design.key,
          segment,
          family.id,
          format,
          "realistic",
          "realistic-bytes",
          `${realisticResult.bytes} bytes excede ${MAX_BYTES}`,
        );
      }
      const realisticExpectedMime = expectedMimeType(design.variant.photoTreatment);
      if (realisticResult.mimeType !== realisticExpectedMime) {
        addCohortIssue(
          design.key,
          segment,
          family.id,
          format,
          "realistic",
          "realistic-mime",
          `${realisticResult.mimeType}, esperado ${realisticExpectedMime}`,
        );
      }
      for (const message of validateContrast(realistic.meta.colors)) {
        addCohortIssue(
          design.key,
          segment,
          family.id,
          format,
          "realistic",
          "realistic-contrast",
          message,
        );
      }
      for (const message of validateGeometry(realisticBuilt.spec.layers, format)) {
        addCohortIssue(
          design.key,
          segment,
          family.id,
          format,
          "realistic",
          "realistic-geometry",
          message,
        );
      }
      if (SPARSE_STORY_FAMILIES.has(design.layoutId)) {
        for (const message of validateSparseStoryServices(realisticBuilt.spec.layers, format)) {
          addCohortIssue(
            design.key,
            segment,
            family.id,
            format,
            "realistic",
            "sparse-story-services",
            message,
          );
        }
      }
      for (const message of validateOwnerOnly(realisticBuilt.spec.layers, restricted, REALISTIC_DATA)) {
        addCohortIssue(
          design.key,
          segment,
          family.id,
          format,
          "realistic",
          "realistic-owner-only",
          message,
        );
      }

      if (PHASE_A_DESIGN_FAMILY_IDS.includes(family.id)) {
        const capacity = design.capabilities?.serviceCapacity ?? { min: 0, max: 8 };
        for (let serviceCount = capacity.min; serviceCount <= capacity.max; serviceCount += 1) {
          const capacityData = dataWithServiceCount(serviceCount);
          const capacityResolved = resolveDesign({
            design,
            skin,
            data: capacityData,
            overrides: FULL_OVERRIDES,
            format,
            advertisingRestricted: restricted,
          });
          const serviceBox = contentBoxes(capacityResolved.layers).find(
            (box) => box.id === "services",
          );
          const renderedServices = renderedServiceCount(capacityResolved.layers);
          const geometryErrors = validateGeometry(capacityResolved.layers, format);
          const geometryValid = geometryErrors.length === 0;
          serviceCapacityDetail.push({
            designKey: design.key,
            designVersion: design.version,
            family: family.id,
            segment,
            format,
            requestedServices: serviceCount,
            renderedServices,
            hasServicesBox: Boolean(serviceBox),
            geometryValid,
          });
          if (serviceCount === 0 && serviceBox) {
            addCohortIssue(
              design.key,
              segment,
              family.id,
              format,
              "service-capacity",
              "service-capacity-zero",
              "serviços ausentes reservaram espaço",
            );
          }
          if (serviceCount > 0 && !serviceBox) {
            addCohortIssue(
              design.key,
              segment,
              family.id,
              format,
              "service-capacity",
              "service-capacity-missing",
              `${serviceCount} serviços não renderizaram`,
            );
          }
          if (renderedServices !== serviceCount) {
            addCohortIssue(
              design.key,
              segment,
              family.id,
              format,
              "service-capacity",
              "service-capacity-count",
              `${serviceCount} serviços solicitados, ${renderedServices} renderizados`,
            );
          }
          for (const message of geometryErrors) {
            addCohortIssue(
              design.key,
              segment,
              family.id,
              format,
              "service-capacity",
              "service-capacity-geometry",
              `${serviceCount} serviços: ${message}`,
            );
          }
        }

        const optionalPhotoData = {
          ...FULL_DATA,
          photoUrl: ownerPhotoDataUrl,
        };
        const optionalPhotoBuilt = await buildDesignSpecFromDesign(design, {
          designKey: design.key,
          designVersion: design.version,
          segment,
          data: optionalPhotoData,
          overrides: FULL_OVERRIDES,
          format,
          advertisingRestricted: restricted,
        });
        const optionalPhotoResult = await renderPostSpecWithRetry(optionalPhotoBuilt.spec);
        const optionalPhotoMetadata = await sharp(optionalPhotoResult.buffer).metadata();
        const expected = DESIGN_FORMAT_DIMS[format];
        const optionalPhotoGeometryErrors = validateGeometry(
          optionalPhotoBuilt.spec.layers,
          format,
        );
        const optionalPhotoGeometryValid = optionalPhotoGeometryErrors.length === 0;
        const photoApplied = optionalPhotoBuilt.spec.layers.some(
          (layer) => layer.kind === "photo",
        );
        optionalPhotoDetail.push({
          designKey: design.key,
          designVersion: design.version,
          family: family.id,
          segment,
          format,
          photoApplied,
          width: optionalPhotoMetadata.width ?? 0,
          height: optionalPhotoMetadata.height ?? 0,
          bytes: optionalPhotoResult.bytes,
          mimeType: optionalPhotoResult.mimeType,
          sha256: createHash("sha256").update(optionalPhotoResult.buffer).digest("hex"),
          geometryValid: optionalPhotoGeometryValid,
        });
        if (
          optionalPhotoMetadata.width !== expected.w ||
          optionalPhotoMetadata.height !== expected.h
        ) {
          addCohortIssue(
            design.key,
            segment,
            family.id,
            format,
            "optional-photo",
            "optional-photo-dimensions",
            `${optionalPhotoMetadata.width}×${optionalPhotoMetadata.height}; esperado ${expected.w}×${expected.h}`,
          );
        }
        if (optionalPhotoResult.bytes > MAX_BYTES) {
          addCohortIssue(
            design.key,
            segment,
            family.id,
            format,
            "optional-photo",
            "optional-photo-bytes",
            `${optionalPhotoResult.bytes} bytes excede ${MAX_BYTES}`,
          );
        }
        if (optionalPhotoResult.mimeType !== "image/jpeg") {
          addCohortIssue(
            design.key,
            segment,
            family.id,
            format,
            "optional-photo",
            "optional-photo-mime",
            `${optionalPhotoResult.mimeType}, esperado image/jpeg`,
          );
        }
        if (!photoApplied) {
          addCohortIssue(
            design.key,
            segment,
            family.id,
            format,
            "optional-photo",
            "optional-photo-missing",
            "foto opcional do dono não foi aplicada",
          );
        }
        for (const message of optionalPhotoGeometryErrors) {
          addCohortIssue(
            design.key,
            segment,
            family.id,
            format,
            "optional-photo",
            "optional-photo-geometry",
            message,
          );
        }
      }
      const emptyAreaProfiles = [
        {
          profile: "full" as const,
          ratio: emptyAreaRatio(contentBoxes(built.spec.layers), format),
          description: restricted
            ? FULL_RESTRICTED_EMPTY_AREA_PROFILE
            : FULL_EMPTY_AREA_PROFILE,
        },
        {
          profile: "realistic" as const,
          ratio: emptyAreaRatio(contentBoxes(realisticBuilt.spec.layers), format),
          description: restricted
            ? RESTRICTED_EMPTY_AREA_PROFILE
            : EMPTY_AREA_PROFILE,
        },
      ];
      for (const profileResult of emptyAreaProfiles) {
        const metrics = assessEmptyAreaRatio(profileResult.ratio, format);
        maxEmptyAreaByProfile[profileResult.profile][format] = Math.max(
          maxEmptyAreaByProfile[profileResult.profile][format],
          metrics.ratio,
        );
        if (referenceFamilies.has(design.layoutId)) {
          referenceEmptyAreaByProfile[profileResult.profile][format] = Math.max(
            referenceEmptyAreaByProfile[profileResult.profile][format],
            metrics.ratio,
          );
        }
        if (metrics.outcome === "invalid" || metrics.outcome === "failure") {
          addCohortIssue(
            design.key,
            segment,
            family.id,
            format,
            profileResult.profile,
            `empty-area-${profileResult.profile}`,
            `${profileResult.profile}: ${(metrics.ratio * 100).toFixed(2)}% da altura sem conteúdo; máximo ${(
              metrics.limitRatio * 100
            ).toFixed(0)}%`,
          );
        } else if (metrics.outcome === "warning") {
          warnings.push({
            code: "empty-area-slack",
            designKey: design.key,
            segment,
            family: family.id,
            format,
            profile: profileResult.profile,
            profileDescription: profileResult.description,
            advertisingRestricted: restricted,
            emptyAreaRatio: Number(metrics.ratio.toFixed(6)),
            limitRatio: metrics.limitRatio,
            slackPercentagePoints: Number(metrics.slackPercentagePoints.toFixed(4)),
          });
        }
      }

      const realisticSha256 = createHash("sha256")
        .update(realisticResult.buffer)
        .digest("hex");
      const realisticHash = await dHash(realisticResult.buffer);
      const realisticRecord: RenderRecord = {
        designKey: design.key,
        designVersion: design.version,
        family: family.id,
        segment,
        format,
        profile: "realistic",
        width: realisticMetadata.width ?? 0,
        height: realisticMetadata.height ?? 0,
        bytes: realisticResult.bytes,
        mimeType: realisticResult.mimeType,
        sha256: realisticSha256,
        dHash: realisticHash,
        emptyAreaRatio: emptyAreaProfiles[1]!.ratio,
        buffer: realisticResult.buffer,
      };
      realisticRecords.push(realisticRecord);
      realisticSegmentRecords.push(realisticRecord);

      const sha256 = createHash("sha256").update(result.buffer).digest("hex");
      const hash = await dHash(result.buffer);
      const record: RenderRecord = {
        designKey: design.key,
        designVersion: design.version,
        family: family.id,
        segment,
        format,
        profile: "full",
        width: metadata.width ?? 0,
        height: metadata.height ?? 0,
        bytes: result.bytes,
        mimeType: result.mimeType,
        sha256,
        dHash: hash,
        emptyAreaRatio: emptyAreaProfiles[0]!.ratio,
        buffer: result.buffer,
      };
      records.push(record);
      segmentRecords.push(record);

      // Determinismo real: repete cada render (sem cache de arte) e compara
      // os bytes completos. Os 966 designs×formatos são verificados.
      const repeated = await renderPostSpecWithRetry(built.spec);
      const repeatedSha = createHash("sha256").update(repeated.buffer).digest("hex");
      if (repeatedSha !== sha256) {
        addCohortIssue(
          design.key,
          segment,
          family.id,
          format,
          "full",
          "determinism",
          `${sha256} != ${repeatedSha}`,
        );
      }
    }
    bySegment.set(segment, segmentRecords);
    realisticBySegment.set(segment, realisticSegmentRecords);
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
      addPairIssue(
        owners,
        "full",
        "sha256-duplicate",
        `${sha} repetido em ${owners
          .map((owner) => `${owner.designKey}/${owner.format}`)
          .join(", ")}`,
      );
    }
  }

  const realisticShaOwners = new Map<string, RenderRecord[]>();
  for (const record of realisticRecords) {
    const owners = realisticShaOwners.get(record.sha256) ?? [];
    owners.push(record);
    realisticShaOwners.set(record.sha256, owners);
  }
  for (const [sha, owners] of realisticShaOwners) {
    if (owners.length > 1) {
      addPairIssue(
        owners,
        "realistic",
        "realistic-sha256-duplicate",
        `${sha} repetido no perfil realista em ${owners
          .map((owner) => `${owner.designKey}/${owner.format}`)
          .join(", ")}`,
      );
    }
  }

  const segmentFormatGroups = new Map<string, RenderRecord[]>();
  const segmentFormatHashGroups = new Map<string, Map<string, RenderRecord[]>>();
  const globalHashGroups = new Map<string, RenderRecord[]>();
  for (const record of records) {
    const segmentFormat = `${record.segment}|${record.format}`;
    const sameSegmentFormat = segmentFormatGroups.get(segmentFormat) ?? [];
    sameSegmentFormat.push(record);
    segmentFormatGroups.set(segmentFormat, sameSegmentFormat);

    const segmentFormatHashes =
      segmentFormatHashGroups.get(segmentFormat) ?? new Map<string, RenderRecord[]>();
    const sameSegmentFormatHash = segmentFormatHashes.get(record.dHash) ?? [];
    sameSegmentFormatHash.push(record);
    segmentFormatHashes.set(record.dHash, sameSegmentFormatHash);
    segmentFormatHashGroups.set(segmentFormat, segmentFormatHashes);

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
          addPairIssue(
            [groupRecords[i], groupRecords[j]],
            "full",
            "dhash-not-distinct",
            `${group}: distância ${distance} < ${MIN_SAME_SEGMENT_FORMAT_HAMMING} entre ${groupRecords[i].designKey} e ${groupRecords[j].designKey}`,
          );
        }
      }
    }
  }

  const realisticSegmentFormatGroups = new Map<string, RenderRecord[]>();
  for (const record of realisticRecords) {
    const segmentFormat = `${record.segment}|${record.format}`;
    const groupRecords = realisticSegmentFormatGroups.get(segmentFormat) ?? [];
    groupRecords.push(record);
    realisticSegmentFormatGroups.set(segmentFormat, groupRecords);
  }
  let realisticMinSegmentFormatHamming = 64;
  for (const [group, groupRecords] of realisticSegmentFormatGroups) {
    for (let i = 0; i < groupRecords.length; i++) {
      for (let j = i + 1; j < groupRecords.length; j++) {
        const distance = hamming(groupRecords[i].dHash, groupRecords[j].dHash);
        realisticMinSegmentFormatHamming = Math.min(
          realisticMinSegmentFormatHamming,
          distance,
        );
        if (distance < MIN_SAME_SEGMENT_FORMAT_HAMMING) {
          addPairIssue(
            [groupRecords[i], groupRecords[j]],
            "realistic",
            "realistic-dhash-not-distinct",
            `${group}: distância realista ${distance} < ${MIN_SAME_SEGMENT_FORMAT_HAMMING} entre ${groupRecords[i].designKey} e ${groupRecords[j].designKey}`,
          );
        }
      }
    }
  }

  for (const [segmentFormat, hashGroups] of segmentFormatHashGroups) {
    for (const [hash, owners] of hashGroups) {
      if (owners.length > 1) {
        addPairIssue(
          owners,
          "full",
          "dhash-duplicate-within-segment-format",
          `${segmentFormat}: dHash ${hash} repetido em ${owners
            .map((owner) => `${owner.designKey}/${owner.format}`)
            .join(", ")}`,
        );
      }
    }
  }

  const globalDHashDuplicateGroups = [...globalHashGroups]
    .filter(([, owners]) => owners.length > 1)
    .map(([hash, owners]) => ({
      dHash: hash,
      owners: owners.map((owner) => `${owner.designKey}/${owner.format}`),
    }));

  const legacyBaseline = selectedSegment
    ? undefined
    : (() => {
        const comparison = compareLegacyBaseline(
          LEGACY_BASELINE_FIXTURE,
          [...records, ...realisticRecords].map((record) => ({
            designKey: record.designKey,
            format: record.format,
            profile: record.profile,
            sha256: record.sha256,
          })),
        );
        for (const mismatch of comparison.mismatches) {
          failures.push({
            designKey: mismatch.designKey,
            format: mismatch.format,
            code: "legacy-baseline-hash-mismatch",
            message:
              `${mismatch.profile}: ${mismatch.reason}; esperado ${mismatch.expectedSha256}; ` +
              `atual ${mismatch.actualSha256 ?? "ausente"}`,
          });
        }
        return {
          reportSha256: LEGACY_BASELINE_SOURCE_REPORT_SHA256,
          tupleSha256: LEGACY_BASELINE_TUPLE_SHA256,
          ...comparison,
        };
      })();

  const contactSheets: string[] = [];
  if (!selectedSegment) {
    const reviewSegments = DESIGN_SEGMENTS.filter((segment) =>
      (bySegment.get(segment) ?? []).some((record) =>
        PHASE_A_DESIGN_FAMILY_IDS.includes(record.family),
      ),
    );
    for (let offset = 0; offset < reviewSegments.length; offset += 3) {
      const group = reviewSegments.slice(offset, offset + 3);
      const groupRecords = group.flatMap((segment) => [
        ...(bySegment.get(segment) ?? []).filter((record) =>
          PHASE_A_DESIGN_FAMILY_IDS.includes(record.family),
        ),
        ...(realisticBySegment.get(segment) ?? []).filter((record) =>
          PHASE_A_DESIGN_FAMILY_IDS.includes(record.family),
        ),
      ]);
      const groupLabel = group
        .map((segment) => segment.toLowerCase().replaceAll("_", "-"))
        .join("-");
      const file = path.join(
        REVIEW_PACK_DIR,
        `lote-a-${String(offset / 3 + 1).padStart(2, "0")}-${groupLabel}.jpg`,
      );
      contactSheets.push(await makeContactSheet(groupRecords, file));
    }
    if (contactSheets.length > 8) {
      throw new Error(`Review pack excedeu 8 folhas: ${contactSheets.length}`);
    }
  }

  const reviewPack = {
    files: contactSheets.map((sheet) => {
      const buffer = readFileSync(path.join(ROOT, sheet));
      return {
        file: sheet,
        sha256: createHash("sha256").update(buffer).digest("hex"),
        bytes: buffer.length,
      };
    }),
  };

  const failedDesignKeys = [...new Set(failures.map((failure) => failure.designKey))].sort();
  warnings.sort(
    (left, right) =>
      FORMATS.indexOf(left.format) - FORMATS.indexOf(right.format) ||
      left.profile.localeCompare(right.profile) ||
      left.designKey.localeCompare(right.designKey) ||
      left.family.localeCompare(right.family),
  );
  const uniqueHashes = new Set(records.map((record) => record.dHash)).size;
  let globalMinHamming = 64;
  for (let i = 0; i < records.length; i++) {
    for (let j = i + 1; j < records.length; j++) {
      globalMinHamming = Math.min(globalMinHamming, hamming(records[i].dHash, records[j].dHash));
    }
  }

  const report = {
    generatedAt: new Date().toISOString(),
    qaVersion: QA_REPORT_VERSION,
    scope: selectedSegment ?? "ALL",
    catalogCandidateSha256: candidateFingerprint,
    catalogInventorySha256: inventoryFingerprint,
    renderImplementation,
    ...(legacyBaseline ? { legacyBaseline } : {}),
    expectedRenders: designs.length * FORMATS.length,
    renders: records.length,
    expectedRealisticRenders: designs.length * FORMATS.length,
    realisticRenders: realisticRecords.length,
    failures,
    failedDesignKeys,
    warnings,
    uniqueSha256: new Set(records.map((record) => record.sha256)).size,
    uniqueDHash: uniqueHashes,
    realisticUniqueSha256: new Set(realisticRecords.map((record) => record.sha256)).size,
    realisticUniqueDHash: new Set(realisticRecords.map((record) => record.dHash)).size,
    minDHashHammingWithinSegmentAndFormat: minSegmentFormatHamming,
    // Observação informativa: o gate dHash de 10 bits permanece no perfil
    // completo; esta distância realista é publicada sem ampliar o gate.
    realisticMinDHashHammingWithinSegmentAndFormat: realisticMinSegmentFormatHamming,
    minDHashHammingGlobal: globalMinHamming,
    minRequiredDHashHamming: MIN_SAME_SEGMENT_FORMAT_HAMMING,
    stockMosaic: {
      maxNeighborRatio: stockPreflight.maxMosaicRatio,
      averageNeighborRatio: stockPreflight.averageMosaicRatio,
      luminanceThreshold: STOCK_MOSAIC_LUMINANCE_THRESHOLD,
      maxAllowedNeighborRatio: STOCK_MOSAIC_MAX_NEIGHBOR_RATIO,
    },
    emptyArea: {
      profiles: [...EMPTY_AREA_PROFILE_IDS],
      evaluation: "rendered-and-resolved",
      maxObservedByFormat: {
        full: {
          square: Number(maxEmptyAreaByProfile.full.square.toFixed(3)),
          portrait: Number(maxEmptyAreaByProfile.full.portrait.toFixed(3)),
          story: Number(maxEmptyAreaByProfile.full.story.toFixed(3)),
        },
        realistic: {
          square: Number(maxEmptyAreaByProfile.realistic.square.toFixed(3)),
          portrait: Number(maxEmptyAreaByProfile.realistic.portrait.toFixed(3)),
          story: Number(maxEmptyAreaByProfile.realistic.story.toFixed(3)),
        },
      },
      limitsByFormat: { ...MAX_EMPTY_AREA_RATIO_BY_FORMAT },
      referenceMaxByFormat: {
        full: {
          square: Number(referenceEmptyAreaByProfile.full.square.toFixed(3)),
          portrait: Number(referenceEmptyAreaByProfile.full.portrait.toFixed(3)),
          story: Number(referenceEmptyAreaByProfile.full.story.toFixed(3)),
        },
        realistic: {
          square: Number(referenceEmptyAreaByProfile.realistic.square.toFixed(3)),
          portrait: Number(referenceEmptyAreaByProfile.realistic.portrait.toFixed(3)),
          story: Number(referenceEmptyAreaByProfile.realistic.story.toFixed(3)),
        },
      },
      warningThresholdPercentagePoints: EMPTY_AREA_WARNING_SLACK_PERCENTAGE_POINTS,
    },
    globalDHashDuplicateGroups,
    maxBytes: Math.max(...records.map((record) => record.bytes)),
    totalBytes: records.reduce((sum, record) => sum + record.bytes, 0),
    realisticMaxBytes: Math.max(...realisticRecords.map((record) => record.bytes)),
    realisticTotalBytes: realisticRecords.reduce((sum, record) => sum + record.bytes, 0),
    // Métricas de cobertura: quanto do QA foi realmente exercitado e com
    // quais portões (gate 10 bits, teto de 400 KiB, 966 renders, 69 stocks).
    restrictedDesigns: designs.filter((design) =>
      isAdvertisingRestricted(design.segments[0])
    ).length,
    restrictedFullRenders: records.filter((record) =>
      isAdvertisingRestricted(record.segment)
    ).length,
    restrictedRealisticRenders: realisticRecords.filter((record) =>
      isAdvertisingRestricted(record.segment)
    ).length,
    restrictedRenders:
      records.filter((record) => isAdvertisingRestricted(record.segment)).length +
      realisticRecords.filter((record) => isAdvertisingRestricted(record.segment)).length,
    checks: {
      ownerOnly: records.length * 2 + realisticRecords.length,
      contrast: records.length + realisticRecords.length,
      geometry: records.length + realisticRecords.length,
      realisticProfile: realisticRecords.length,
      emptyArea: records.length + realisticRecords.length,
      determinism: records.length,
      serviceCapacity:
        designs.filter((design) => PHASE_A_DESIGN_FAMILY_IDS.includes(design.layoutId))
          .length * FORMATS.length * 9,
      optionalPhoto:
        designs.filter((design) => PHASE_A_DESIGN_FAMILY_IDS.includes(design.layoutId))
          .length * FORMATS.length,
      restrictedGate:
        records.filter((record) => isAdvertisingRestricted(record.segment)).length +
        realisticRecords.filter((record) => isAdvertisingRestricted(record.segment)).length,
    },
    gates: {
      dHashHamming: MIN_SAME_SEGMENT_FORMAT_HAMMING,
      maxArtBytes: MAX_BYTES,
      expectedRenders: designs.length * FORMATS.length,
      minStockAssets: 69,
    },
    durationMs: Date.now() - startedAt,
    contactSheets,
    reviewPack,
    serviceCapacityDetail,
    optionalPhotoDetail,
    rendersDetail: records.map(({ buffer: _buffer, ...record }) => record),
    realisticRendersDetail: realisticRecords.map(({ buffer: _buffer, ...record }) => record),
  };
  writeFileSync(reportFile, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  writeFileSync(
    failedFile,
    `${JSON.stringify({ failedDesignKeys, failures }, null, 2)}\n`,
    "utf8"
  );
  if (!selectedSegment) {
    const reportBytes = readFileSync(reportFile);
    writeFileSync(
      REVIEW_INDEX,
      `${JSON.stringify(
        {
          generatedAt: report.generatedAt,
          reportSha256: createHash("sha256").update(reportBytes).digest("hex"),
          catalogCandidateSha256: report.catalogCandidateSha256,
          renderImplementationSha256: report.renderImplementation.sha256,
          files: reviewPack.files,
        },
        null,
        2,
      )}\n`,
      "utf8"
    );
  }

  console.log(
    `QA: ${records.length} renders + ${realisticRecords.length} realistas, ` +
      `${failures.length} falhas, ${warnings.length} alertas, ${uniqueHashes} dHash únicos, ` +
      `min Hamming/segmento ${minSegmentFormatHamming}/` +
      `${realisticMinSegmentFormatHamming}, ` +
      `${Math.round((Date.now() - startedAt) / 1000)}s`
  );
  console.log(`Relatório: ${path.relative(ROOT, reportFile)}`);
  console.log(`Falhas: ${path.relative(ROOT, failedFile)}`);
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
