/**
 * Fase de MÍDIA do showcase (`--media=<dir>`).
 *
 * O diretório (padrão `<monorepo>/postsbusinesscategories`) tem duas raízes:
 *
 * ```
 * <dir>/products/<segmento>/*.png   → foto de `Product.imageUrl`
 * <dir>/posts/<segmento>/*.png      → foto de `PostMedia` (galeria) + posts
 * ```
 *
 * Este módulo é **puro** (não toca banco nem storage): lê os arquivos, monta o
 * plano `arquivo → produto/serviço` e processa bytes com `sharp`. A execução
 * (upload antes de gravar a URL, upserts, verify e purge) fica em
 * `demoShowcaseSeed.ts`.
 *
 * Regras de pareamento (testadas em `demoShowcaseMedia.spec.ts`):
 * - pasta → segmento: UM mapa tipado e normalizado (trim/NFC/sem acento);
 * - arquivo → produto: similaridade global ÓTIMA (atribuição bijetiva) com
 *   score por bigramas; pareamento sem folga mínima é erro de ambiguidade —
 *   nunca se escolhe "no chute";
 * - foto → serviço: regra explícita de palavra-chave (nome do serviço preso
 *   por palavra inteira OU token ≥4 com Dice ≥0,7). Sem match → `title` e
 *   `priceCents` ficam `null`.
 */
import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

import type { BusinessSegment } from "@/modules/barbershops/dtos/IBarbershopResponseDTO";
import { POST_MEDIA_MAX_BYTES } from "@/shared/constants/imageSpecs";
import type { DemoShowcaseManifestBusiness } from "./demoShowcaseAssets";
import { demoShowcaseFingerprint } from "./demoShowcaseAssets";
import { demoShowcaseUuid } from "./demoShowcaseHelpers";

// ─── Namespaces, pastas de storage e limites ─────────────────────────────────

/** Namespace de UUID das linhas novas desta fase (prefixo fixture `d1a0b031-`). */
export const DEMO_MEDIA_NAMESPACE = "d1a0b031";
/** Raiz dos assets públicos desta fase — o purge só apaga sob este prefixo. */
export const DEMO_MEDIA_ASSET_ROOT = "demo-showcase";
/** Namespace dos produtos da densidade (`d1a0b00b-`). */
export const DEMO_MEDIA_PRODUCT_UUID_PREFIX = "d1a0b00b-";
/** `public_id` determinístico das fotos de produto (da UUID do produto). */
export const DEMO_MEDIA_PRODUCT_PUBLIC_ID_PREFIX = "demo-showcase/products";
/** `public_id` determinístico das fotos de galeria (da UUID do `PostMedia`). */
export const DEMO_MEDIA_PHOTO_PUBLIC_ID_PREFIX = "demo-showcase/media";

/** Espelho de `GALLERY_MAX_PHOTOS` (PostMediaController) — a spec compara os dois. */
export const DEMO_MEDIA_GALLERY_MAX_PHOTOS = 30;
/**
 * BLOCO C: toda pasta que participa da fase publica `min(4, fotos)` posts —
 * 2–4 quando há fotos suficientes. Menos de 2 fotos é ERRO (não dá para
 * montar uma galeria coerente com um único post).
 */
export const DEMO_MEDIA_GALLERY_POSTS_MAX = 4;
export const DEMO_MEDIA_GALLERY_MIN_PHOTOS = 2;
/** Produtos: lado maior ≤1200 px, qualidade ~82, ≤ `POST_MEDIA_MAX_BYTES`. */
export const DEMO_MEDIA_PRODUCT_MAX_SIDE = 1200;
export const DEMO_MEDIA_PRODUCT_QUALITY = 82;
/** Posts/galeria: largura ≤2000 px, ≤ `POST_MEDIA_MAX_BYTES` (5 MB). */
export const DEMO_MEDIA_POST_MAX_WIDTH = 2000;
export const DEMO_MEDIA_POST_QUALITY = 80;

/** Score mínimo de um arquivo de produto para virar foto de produto. */
export const DEMO_MEDIA_PRODUCT_MIN_SCORE = 0.7;
/**
 * Folga mínima do pareamento: se trocar o par por qualquer outra atribuição
 * perde menos que isto, o par é ambíguo e o plano FALHA (sem adivinhar).
 */
export const DEMO_MEDIA_PRODUCT_AMBIGUITY_MARGIN = 0.04;

/** Prefixo de arquivos/pastas ignorados (`__MACOSX`, `.DS_Store`). */
const IGNORED_MEDIA_ENTRY = /^(?:\.|__)/u;

// ─── Mapa pasta → segmento ───────────────────────────────────────────────────

/**
 * ÚNICA fonte de verdade pasta → segmento. As chaves são normalizadas
 * (`normalizeMediaFolder`): trim, NFC, minúsculas e sem acento — `posts/ barber`
 * (espaço à esquerda) e `jet wash` (espaço no meio) caem sozinhos.
 */
export const DEMO_MEDIA_FOLDER_SEGMENTS = Object.freeze({
  barber: "BARBERSHOP",
  eyelash: "LASH_BROW_STUDIO",
  "jet wash": "CAR_WASH",
  makeup: "MAKEUP_STUDIO",
  mechanics: "AUTO_REPAIR",
  nails: "NAIL_STUDIO",
  petshop: "PETSHOP",
  photographer: "PHOTO_STUDIO",
  physiotherapist: "PHYSIOTHERAPY",
  spa: "SPA",
  tattoo: "TATTOO_PIERCING",
} satisfies Readonly<Record<string, BusinessSegment>>);

/** Nomes de pasta aceitos pelo único mapa tipado da fase. */
export type DemoMediaFolder = keyof typeof DEMO_MEDIA_FOLDER_SEGMENTS;

/** Normalização de NOME DE PASTA (chave do mapa acima). */
export function normalizeMediaFolder(folder: string): string {
  return folder
    .normalize("NFC")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/gu, "")
    .toLocaleLowerCase("pt-BR")
    .replace(/[^a-z0-9]+/gu, " ")
    .trim();
}

/** Segmento da pasta, ou `null` quando a pasta não é conhecida. */
export function demoMediaSegmentForFolder(folder: string): BusinessSegment | null {
  const key = normalizeMediaFolder(folder);
  if (!Object.hasOwn(DEMO_MEDIA_FOLDER_SEGMENTS, key)) return null;
  return DEMO_MEDIA_FOLDER_SEGMENTS[key as DemoMediaFolder];
}

// ─── Normalização de texto (NFC/NFD, acentos, pontuação) ─────────────────────

/** Texto comparável: NFC → minúsculas → sem acento → só letras/números. */
export function normalizeMediaText(value: string): string {
  return value
    .normalize("NFC")
    .toLocaleLowerCase("pt-BR")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/gu, "")
    .replace(/[^a-z0-9]+/gu, " ")
    .trim();
}

/** Palavras de ligação que não distinguem produto/serviço. */
const MEDIA_STOPWORDS = new Set([
  "a", "o", "as", "os", "um", "uma", "de", "do", "da", "dos", "das", "em", "no",
  "na", "nos", "nas", "e", "ou", "para", "por", "com", "sem", "sobre", "entre",
  "ao", "aos", "in", "on", "of", "to", "for", "with", "and", "the",
]);

/** Tokens significativos (sem acento, sem pontuação, sem palavra de ligação). */
export function mediaTokens(value: string): string[] {
  const normalized = normalizeMediaText(value);
  if (!normalized) return [];
  return normalized
    .split(" ")
    .filter(token => !MEDIA_STOPWORDS.has(token))
    .filter(token => !/^\d{1,2}$/u.test(token)); // "(1)", "2" são ruído de nome
}

function bigrams(token: string): Set<string> {
  if (token.length === 1) return new Set([token]);
  const grams = new Set<string>();
  for (let index = 0; index < token.length - 1; index += 1) {
    grams.add(token.slice(index, index + 2));
  }
  return grams;
}

/** Dice sobre bigramas (0..1), com tolerância explícita a token truncado. */
export function mediaTokenSimilarity(left: string, right: string): number {
  if (left === right) return 1;
  const leftGrams = bigrams(left);
  const rightGrams = bigrams(right);
  let common = 0;
  for (const gram of leftGrams) if (rightGrams.has(gram)) common += 1;
  const dice = (2 * common) / (leftGrams.size + rightGrams.size);

  // Nomes de arquivo às vezes vêm truncados no fim (`automot…`). Um prefixo
  // com pelo menos 4 letras é evidência de truncamento, não semelhança fortuita.
  const shortest = left.length <= right.length ? left : right;
  const longest = left.length <= right.length ? right : left;
  if (shortest.length >= 4 && longest.startsWith(shortest)) {
    return Math.max(dice, 0.85);
  }
  return dice;
}

/**
 * Similaridade entre dois rótulos (ex.: nome de produto × nome de arquivo):
 * média dos melhores pares de tokens nos DOIS sentidos, mais bônus quando um
 * lado é todo contido no outro ("Shampoo masculino" ⊂ "… com Hidratação").
 */
export function mediaSimilarity(left: string, right: string): number {
  const leftTokens = mediaTokens(left);
  const rightTokens = mediaTokens(right);
  if (leftTokens.length === 0 || rightTokens.length === 0) return 0;

  const bestFor = (source: string[], target: string[]): number =>
    source.reduce(
      (sum, token) =>
        sum + target.reduce((best, other) => Math.max(best, mediaTokenSimilarity(token, other)), 0),
      0,
    ) / source.length;

  const forward = bestFor(leftTokens, rightTokens);
  const backward = bestFor(rightTokens, leftTokens);
  let score = (forward + backward) / 2;

  const contained = (source: string[], target: string[]): boolean =>
    source.some(token => token.length >= 4) &&
    source.every(token =>
      target.some(other => mediaTokenSimilarity(token, other) >= 0.8),
    );
  if (contained(leftTokens, rightTokens) || contained(rightTokens, leftTokens)) {
    score = Math.min(1, score + 0.15);
  }
  return score;
}

// ─── Carregamento do diretório (só nomes; nenhum byte é aberto aqui) ─────────

export interface DemoMediaFileEntry {
  /** Pasta do segmento como gravada no disco (ex.: `jet wash`, ` barber`). */
  folder: string;
  fileName: string;
  absolutePath: string;
}

export interface DemoMediaFiles {
  products: DemoMediaFileEntry[];
  posts: DemoMediaFileEntry[];
}

export type DemoMediaKind = keyof DemoMediaFiles;

/** Metadados de UM arquivo — obtidos por `sharp.metadata`, sem decode visual. */
export interface DemoMediaInventoryFile {
  kind: DemoMediaKind;
  folder: string;
  fileName: string;
  relativePath: string;
  extension: string;
  bytes: number;
  format: string | null;
  width: number | null;
  height: number | null;
  pages: number | null;
  hasAlpha: boolean | null;
  error: string | null;
}

/** Totais por `products/<pasta>` ou `posts/<pasta>`. */
export interface DemoMediaInventoryGroup {
  kind: DemoMediaKind;
  folder: string;
  files: number;
  bytes: number;
  extensions: Record<string, number>;
  formats: Record<string, number>;
  dimensions: Record<string, number>;
  minWidth: number | null;
  maxWidth: number | null;
  minHeight: number | null;
  maxHeight: number | null;
  errors: string[];
}

/** Inventário obrigatório da pasta de origem (contagens + metadados). */
export interface DemoMediaInventory {
  root: string;
  generatedAt: string;
  totals: {
    files: number;
    bytes: number;
    products: number;
    posts: number;
    folders: number;
    extensions: Record<string, number>;
    formats: Record<string, number>;
    errors: number;
  };
  groups: DemoMediaInventoryGroup[];
  files: DemoMediaInventoryFile[];
}

async function readMediaKindDirectory(root: string): Promise<DemoMediaFileEntry[]> {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return [];
    throw error;
  }

  const files: DemoMediaFileEntry[] = [];
  for (const entry of entries) {
    if (IGNORED_MEDIA_ENTRY.test(entry.name)) continue;
    if (!entry.isDirectory()) {
      // Arquivo solto na raiz da categoria: sem pasta → sem segmento.
      files.push({
        folder: "",
        fileName: entry.name.normalize("NFC"),
        absolutePath: path.join(root, entry.name),
      });
      continue;
    }
    const segmentRoot = path.join(root, entry.name);
    const segmentEntries = await readdir(segmentRoot, { withFileTypes: true });
    for (const file of segmentEntries) {
      if (!file.isFile() || IGNORED_MEDIA_ENTRY.test(file.name)) continue;
      files.push({
        folder: entry.name.normalize("NFC"),
        fileName: file.name.normalize("NFC"),
        absolutePath: path.join(segmentRoot, file.name),
      });
    }
  }
  return files.sort(compareDemoMediaFiles);
}

/** Ordem estável por pasta e depois por nome de arquivo (NFC, código a código). */
export function compareDemoMediaFiles(left: DemoMediaFileEntry, right: DemoMediaFileEntry): number {
  if (left.folder !== right.folder) return left.folder < right.folder ? -1 : 1;
  if (left.fileName !== right.fileName) return left.fileName < right.fileName ? -1 : 1;
  return 0;
}

/** Lê só os NOMES de `<dir>/products` e `<dir>/posts` (nada é decodificado). */
export async function loadDemoMediaFiles(mediaDir: string): Promise<DemoMediaFiles> {
  const products = await readMediaKindDirectory(path.join(mediaDir, "products"));
  const posts = await readMediaKindDirectory(path.join(mediaDir, "posts"));
  return { products, posts };
}

function countRecord(
  target: Record<string, number>,
  key: string | null,
): void {
  if (!key) return;
  target[key] = (target[key] ?? 0) + 1;
}

/**
 * Inventário obrigatório: percorre TODOS os arquivos de `products/` e
 * `posts/`, registra extensão/bytes e chama `sharp.metadata` para formato e
 * dimensões. `metadata` lê o cabeçalho — a imagem não é decodificada nem
 * aberta visualmente.
 */
export async function inventoryDemoMedia(
  mediaDir: string,
  files?: DemoMediaFiles,
): Promise<DemoMediaInventory> {
  const source = files ?? (await loadDemoMediaFiles(mediaDir));
  const inventoryFiles: DemoMediaInventoryFile[] = [];

  for (const kind of ["products", "posts"] as const) {
    for (const entry of source[kind]) {
      const extension = path.extname(entry.fileName).toLocaleLowerCase("en-US");
      let bytes = 0;
      let format: string | null = null;
      let width: number | null = null;
      let height: number | null = null;
      let pages: number | null = null;
      let hasAlpha: boolean | null = null;
      let error: string | null = null;

      try {
        bytes = (await stat(entry.absolutePath)).size;
        const metadata = await sharp(entry.absolutePath).metadata();
        format = metadata.format ?? null;
        width = metadata.width ?? null;
        height = metadata.height ?? null;
        pages = metadata.pages ?? null;
        hasAlpha = metadata.hasAlpha ?? null;
        if (!format || !width || !height) {
          error = "metadados sem formato ou dimensões";
        }
      } catch (cause) {
        error = cause instanceof Error ? cause.message : String(cause);
      }

      inventoryFiles.push({
        kind,
        folder: entry.folder,
        fileName: entry.fileName,
        relativePath: path.posix.join(kind, entry.folder, entry.fileName),
        extension,
        bytes,
        format,
        width,
        height,
        pages,
        hasAlpha,
        error,
      });
    }
  }

  const groups: DemoMediaInventoryGroup[] = [];
  const groupKeys = [...new Set(inventoryFiles.map(file => `${file.kind}:${file.folder}`))].sort();
  for (const key of groupKeys) {
    const [kind, folder] = key.split(":", 2) as [DemoMediaKind, string];
    const rows = inventoryFiles.filter(file => file.kind === kind && file.folder === folder);
    const extensions: Record<string, number> = {};
    const formats: Record<string, number> = {};
    const dimensions: Record<string, number> = {};
    const widths = rows.map(row => row.width).filter((value): value is number => value !== null);
    const heights = rows.map(row => row.height).filter((value): value is number => value !== null);
    for (const row of rows) {
      countRecord(extensions, row.extension || "(sem extensão)");
      countRecord(formats, row.format);
      if (row.width && row.height) countRecord(dimensions, `${row.width}x${row.height}`);
    }
    groups.push({
      kind,
      folder,
      files: rows.length,
      bytes: rows.reduce((sum, row) => sum + row.bytes, 0),
      extensions,
      formats,
      dimensions,
      minWidth: widths.length > 0 ? Math.min(...widths) : null,
      maxWidth: widths.length > 0 ? Math.max(...widths) : null,
      minHeight: heights.length > 0 ? Math.min(...heights) : null,
      maxHeight: heights.length > 0 ? Math.max(...heights) : null,
      errors: rows.flatMap(row => (row.error ? [`${row.relativePath}: ${row.error}`] : [])),
    });
  }

  const extensions: Record<string, number> = {};
  const formats: Record<string, number> = {};
  for (const row of inventoryFiles) {
    countRecord(extensions, row.extension || "(sem extensão)");
    countRecord(formats, row.format);
  }

  return {
    root: path.resolve(mediaDir),
    generatedAt: new Date().toISOString(),
    totals: {
      files: inventoryFiles.length,
      bytes: inventoryFiles.reduce((sum, row) => sum + row.bytes, 0),
      products: source.products.length,
      posts: source.posts.length,
      folders: groups.length,
      extensions,
      formats,
      errors: inventoryFiles.filter(row => row.error !== null).length,
    },
    groups,
    files: inventoryFiles,
  };
}

/** Linhas do inventário que exigem erro explícito antes de qualquer escrita. */
export function demoMediaInventoryErrors(inventory: DemoMediaInventory): string[] {
  return inventory.files.flatMap(file =>
    file.error ? [`${file.relativePath}: ${file.error}`] : [],
  );
}

/** Relatório curto, estável e legível no log do seed/verify. */
export function demoMediaInventoryReport(inventory: DemoMediaInventory): string[] {
  const lines = [
    `mídia: ${inventory.totals.files} arquivo(s), ${inventory.totals.bytes} byte(s), ` +
      `${inventory.totals.products} de produto + ${inventory.totals.posts} de post`,
  ];
  for (const group of inventory.groups) {
    const dimensions = group.minWidth && group.minHeight && group.maxWidth && group.maxHeight
      ? `, ${group.minWidth}×${group.minHeight}..${group.maxWidth}×${group.maxHeight}px`
      : "";
    lines.push(
      `  ${group.kind}/${group.folder}: ${group.files} arquivo(s), ${group.bytes} byte(s), ` +
        `extensões ${Object.entries(group.extensions).map(([key, value]) => `${key}=${value}`).join(", ")}` +
        `${dimensions}`,
    );
  }
  return lines;
}

// ─── UUIDs determinísticos ───────────────────────────────────────────────────

/**
 * Identidade de um arquivo da fase: o NOME normalizado (NFC) — o mesmo valor
 * que a leitura grava em `fileName`, que ordena `compareDemoMediaFiles` e que
 * o matching usa (`normalizeMediaText` parte do NFC).
 *
 * BLOCO/identidade por NOME: o UUID de `PostMedia` e do post de galeria é
 * derivado deste fileKey (nunca da posição na pasta). Renomear, adicionar ou
 * remover uma foto NÃO muda o UUID das demais — a linha da foto que saiu do
 * plano vira STALE e o seed aborta apontando `--purge --confirm`.
 */
export function demoMediaPhotoFileKey(fileName: string): string {
  return fileName.normalize("NFC");
}

/**
 * UUID fixture da foto de galeria — derivado do fileKey (NFC) do ARQUIVO,
 * não da posição. O NFC interno garante que NFD e NFC do mesmo nome são o
 * mesmo UUID, mesmo quando a chave chega sem normalização.
 */
export function demoMediaPostMediaUuid(businessId: string, fileKey: string): string {
  return demoShowcaseUuid(
    DEMO_MEDIA_NAMESPACE,
    `demo-showcase:post-media:${businessId}:${fileKey.normalize("NFC")}`,
  );
}

/**
 * UUID fixture do post de galeria — derivado do fileKey da FOTO PRIMÁRIA do
 * post (mesma identidade da `PostMedia` a que ele aponta via `primaryMediaId`).
 */
export function demoMediaGalleryPostUuid(businessId: string, fileKey: string): string {
  return demoShowcaseUuid(
    DEMO_MEDIA_NAMESPACE,
    `demo-showcase:gallery-post:${businessId}:${fileKey.normalize("NFC")}`,
  );
}

/** `public_id` da foto de produto (derivado da UUID fixture do produto). */
export function demoMediaProductPublicId(productId: string): string {
  return `${DEMO_MEDIA_PRODUCT_PUBLIC_ID_PREFIX}/${productId}`;
}

/** `public_id` da foto de galeria (derivado da UUID fixture do `PostMedia`). */
export function demoMediaPhotoPublicId(mediaId: string): string {
  return `${DEMO_MEDIA_PHOTO_PUBLIC_ID_PREFIX}/${mediaId}`;
}

/**
 * `public_id` a partir de uma URL pública — só aceita IDs que ESTE storage
 * devolveu e que estão no nosso prefixo (purge nunca apaga o que não criamos).
 */
export function demoMediaPublicIdFromUrl(
  storage: { extractObjectName(publicUrl: string): string | null },
  publicUrl: string | null | undefined,
  prefix: string,
): string | null {
  if (!publicUrl) return null;
  const objectName = storage.extractObjectName(publicUrl);
  if (!objectName) return null;
  return objectName.startsWith(`${prefix}/`) ? objectName : null;
}

/**
 * Uma `PostMedia` só pertence à fase quando UUID E objectName correspondem ao
 * par determinístico. Isso impede que mídia enviada pela própria API entre
 * no purge/verify por usar apenas um prefixo semelhante.
 */
export function isDemoMediaGalleryFixtureRow(row: {
  id: string;
  objectName: string;
}): boolean {
  return (
    row.id.startsWith(`${DEMO_MEDIA_NAMESPACE}-`) &&
    row.objectName === demoMediaPhotoPublicId(row.id)
  );
}

/**
 * BLOCO D: guarda final do purge — só `deleteObject` em assets sob o
 * namespace `demo-showcase/`. Nenhum public_id fora da fase entra no loop.
 */
export function isDemoMediaFixtureAsset(publicId: string): boolean {
  return publicId.startsWith(`${DEMO_MEDIA_ASSET_ROOT}/`);
}

/**
 * `public_id` de produto da fixture, somente quando a URL aponta EXATAMENTE
 * para o asset derivado da UUID fixture daquele produto.
 */
export function demoMediaProductFixturePublicId(
  storage: { extractObjectName(publicUrl: string): string | null },
  row: { id: string; imageUrl: string | null },
): string | null {
  if (!row.id.startsWith(DEMO_MEDIA_PRODUCT_UUID_PREFIX)) return null;
  const expected = demoMediaProductPublicId(row.id);
  const actual = demoMediaPublicIdFromUrl(
    storage,
    row.imageUrl,
    DEMO_MEDIA_PRODUCT_PUBLIC_ID_PREFIX,
  );
  return actual === expected ? actual : null;
}

// ─── Pareamento arquivo → produto (atribuição global ótima) ──────────────────

export interface DemoMediaProductMatch {
  fileIndex: number;
  productIndex: number;
  score: number;
}

interface AssignmentResult {
  total: number;
  pairs: DemoMediaProductMatch[];
}

/**
 * Atribuição bijetiva (arquivos → produtos distintos) de score MÁXIMO.
 * `blocked` exclui um par — é o que a checagem de ambiguidade usa.
 */
function bestProductAssignment(
  scores: number[][],
  blocked: ReadonlySet<string> = new Set(),
): AssignmentResult {
  const rows = scores.length;
  const cols = scores[0]?.length ?? 0;
  const best: AssignmentResult = { total: Number.NEGATIVE_INFINITY, pairs: [] };
  const used = new Set<number>();
  const pairs: DemoMediaProductMatch[] = [];

  const search = (row: number, total: number): void => {
    if (row === rows) {
      if (total > best.total) {
        best.total = total;
        best.pairs = pairs.map(pair => ({ ...pair }));
      }
      return;
    }
    for (let col = 0; col < cols; col += 1) {
      if (used.has(col) || blocked.has(`${row}:${col}`)) continue;
      used.add(col);
      pairs.push({ fileIndex: row, productIndex: col, score: scores[row][col] });
      search(row + 1, total + scores[row][col]);
      used.delete(col);
      pairs.pop();
    }
  };

  if (rows <= cols && rows > 0) search(0, 0);
  return best;
}

export interface DemoMediaProductAssignment {
  matches: DemoMediaProductMatch[];
  /** `arquivo → produto (score)` — pronto para o relatório. */
  report: string[];
  errors: string[];
  /**
   * Arquivos SEM destino no template (sobra de arquivo, pasta sem produtos).
   * São avisos: o plano não falha por isso — quem falha é produto sem foto.
   */
  warnings: string[];
}

/**
 * Pareamento ótimo em QUALQUER orientação. `bestProductAssignment` exige
 * `rows ≤ cols`; quando há mais ARQUIVOS que produtos a matriz é transposta e
 * os pares voltam sempre como `{ fileIndex, productIndex }`.
 */
function bestMediaPairing(
  scores: number[][],
  blocked: ReadonlySet<string> = new Set(),
): AssignmentResult {
  const rows = scores.length;
  const cols = scores[0]?.length ?? 0;
  if (rows <= cols) return bestProductAssignment(scores, blocked);

  const transposed: number[][] = Array.from({ length: cols }, (_, col) =>
    Array.from({ length: rows }, (_, row) => scores[row][col]),
  );
  const transposedBlocked = new Set<string>();
  for (const key of blocked) {
    const [row, col] = key.split(":").map(Number);
    transposedBlocked.add(`${col}:${row}`);
  }
  const result = bestProductAssignment(transposed, transposedBlocked);
  return {
    total: result.total,
    pairs: result.pairs.map(pair => ({
      fileIndex: pair.productIndex,
      productIndex: pair.fileIndex,
      score: scores[pair.productIndex][pair.fileIndex],
    })),
  };
}

/**
 * Pareia arquivos de `products/<pasta>` com os produtos do template.
 *
 * Invariante do BLOCO B: **produto sem imagem é ERRO** (todo produto do
 * segmento em escopo precisa da sua foto) e **arquivo sem produto é AVISO**
 * (sobra de arquivo ou pasta sem produto no template não derruba o plano).
 * Score baixo e pareamento ambíguo continuam sendo erro — nada é chutado.
 */
export function assignDemoMediaProducts(
  folder: string,
  files: DemoMediaFileEntry[],
  products: Array<{ name: string; matchNames?: readonly string[] }>,
): DemoMediaProductAssignment {
  const errors: string[] = [];
  const warnings: string[] = [];
  const report: string[] = [];
  if (files.length === 0) return { matches: [], report, errors, warnings };
  if (products.length === 0) {
    warnings.push(
      `products/${folder}: ${files.length} arquivo(s) sem produto no template do segmento — ignorado(s): ` +
        files.map(file => file.fileName).join(", "),
    );
    return { matches: [], report, errors, warnings };
  }

  const scores = files.map(file =>
    products.map(product =>
      Math.max(
        mediaSimilarity(file.fileName, product.name),
        ...(product.matchNames ?? []).map(name => mediaSimilarity(file.fileName, name)),
      ),
    ),
  );
  const assignment = bestMediaPairing(scores);
  if (!Number.isFinite(assignment.total)) {
    errors.push(`products/${folder}: não foi possível atribuir cada arquivo a um produto distinto`);
    return { matches: [], report, errors, warnings };
  }

  const matches = assignment.pairs
    .map(pair => ({ ...pair, score: scores[pair.fileIndex][pair.productIndex] }))
    .sort((left, right) => left.fileIndex - right.fileIndex);

  // Arquivo sem destino = AVISO (o produto não fica sem foto: a atribuição é
  // bijetiva do lado dos produtos).
  const matchedFiles = new Set(matches.map(match => match.fileIndex));
  const orphanFiles = files.filter((_, index) => !matchedFiles.has(index));
  if (orphanFiles.length > 0) {
    warnings.push(
      `products/${folder}: ${orphanFiles.length} arquivo(s) sem produto para ${products.length} ` +
        `produto(s) — ignorado(s): ${orphanFiles.map(file => file.fileName).join(", ")}`,
    );
  }

  for (const match of matches) {
    const file = files[match.fileIndex];
    const product = products[match.productIndex];
    report.push(
      `products/${folder} → ${file.fileName} → ${product.name} (score ${match.score.toFixed(2)})`,
    );
    if (match.score < DEMO_MEDIA_PRODUCT_MIN_SCORE) {
      errors.push(
        `products/${folder}/${file.fileName}: sem correspondência em "${product.name}" ` +
          `(score ${match.score.toFixed(2)} < mínimo ${DEMO_MEDIA_PRODUCT_MIN_SCORE.toFixed(2)})`,
      );
      continue;
    }
    // Ambiguidade: existe OUTRA atribuição (sem este par) tão boa quanto?
    const withoutPair = new Set([`${match.fileIndex}:${match.productIndex}`]);
    const alternative = bestMediaPairing(scores, withoutPair);
    if (Number.isFinite(alternative.total) && alternative.total >= assignment.total - DEMO_MEDIA_PRODUCT_AMBIGUITY_MARGIN) {
      const rivals = alternative.pairs
        .filter(pair => pair.fileIndex === match.fileIndex)
        .map(pair => products[pair.productIndex].name);
      errors.push(
        `products/${folder}/${file.fileName}: pareamento ambíguo com "${product.name}" ` +
          `(score ${match.score.toFixed(2)}); alternativas quase equivalentes: ` +
          (rivals.length > 0 ? rivals.join(", ") : "outra atribuição do conjunto"),
      );
    }
  }
  return { matches, report, errors, warnings };
}

// ─── Regra foto → serviço ────────────────────────────────────────────────────

export interface DemoMediaServiceMatch {
  name: string;
  price: number;
}

/**
 * Resultado da regra foto → serviço: o match (ou `null`) **mais** os nomes que
 * empataram no maior comprimento — empate entre serviços DIFERENTOS não casa
 * e é relatado no plano (`report`), nunca chutado.
 */
export interface DemoMediaServiceResolution {
  match: DemoMediaServiceMatch | null;
  tiedNames: string[];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/**
 * Regra EXPLÍCITA de foto → serviço (título + preço da galeria) — **só nome
 * completo**: o nome normalizado do serviço (NFC, minúsculas, sem acento,
 * pontuação → espaço) precisa aparecer no nome normalizado do arquivo como
 * sequência COMPLETA de palavras inteiras, na mesma ordem
 * (`"Antes e Depois_ Tosa Completa Felina"` → `Tosa completa`; `penteadeira`
 * NÃO casa `Penteado`; `Estúdio de Cílios` NÃO casa `Extensão de cílios`).
 * Não há ramo de token nem de Dice — falsos positivos saem do plano.
 *
 * Empate: se mais de um serviço casar, vence o de nome mais longo; empatar em
 * tamanho com serviços DIFERENTOS ⇒ `match = null` com `tiedNames` relatado
 * no plano. Sem match → `title`/`priceCents` ficam `null`.
 */
export function resolveDemoMediaService(
  fileName: string,
  services: Array<{ name: string; price: number }>,
): DemoMediaServiceResolution {
  const normalizedFile = normalizeMediaText(fileName);
  if (!normalizedFile) return { match: null, tiedNames: [] };

  const matched: Array<{ name: string; price: number; length: number }> = [];
  for (const service of services) {
    const normalizedService = normalizeMediaText(service.name);
    if (!normalizedService) continue;
    const bounded = new RegExp(
      `(?:^|[^a-z0-9])${escapeRegExp(normalizedService)}(?:[^a-z0-9]|$)`,
      "u",
    );
    if (bounded.test(normalizedFile)) {
      matched.push({ ...service, length: normalizedService.length });
    }
  }
  if (matched.length === 0) return { match: null, tiedNames: [] };

  const longest = Math.max(...matched.map(service => service.length));
  const longestMatches = matched.filter(service => service.length === longest);
  const distinctNames = new Set(longestMatches.map(service => service.name));
  if (distinctNames.size > 1) {
    // Serviços DIFERENTOS com o mesmo comprimento: sem resposta segura.
    return { match: null, tiedNames: [...distinctNames].sort() };
  }
  const winner = longestMatches[0];
  return { match: { name: winner.name, price: winner.price }, tiedNames: [] };
}

// ─── Plano completo ──────────────────────────────────────────────────────────

export interface DemoMediaProductImage {
  productIndex: number;
  productName: string;
  file: DemoMediaFileEntry;
  score: number;
}

export interface DemoMediaGalleryPhoto {
  /** Posição estável na galeria (0..29), também usada nos posts. */
  index: number;
  /**
   * Identidade do arquivo: nome NFC normalizado. O `index` é a posição desta
   * chave na ordenação estável da pasta — a identidade é função apenas dos
   * NOMES normalizados, nunca da ordem em que o sistema de arquivos devolve.
   */
  fileKey: string;
  file: DemoMediaFileEntry;
  /** Data escalonada: 1 foto a cada 1–2 dias, para trás. */
  createdAt: Date;
  serviceName: string | null;
  title: string | null;
  priceCents: number | null;
}

export interface DemoMediaBusinessPlan {
  businessId: string;
  segment: BusinessSegment;
  folder: string;
  productImages: DemoMediaProductImage[];
  photos: DemoMediaGalleryPhoto[];
  /** Índices (em `photos`) publicados como `feedPost` (2–4). */
  postPhotoIndexes: number[];
}

export interface DemoMediaPlan {
  businesses: DemoMediaBusinessPlan[];
  /** `pasta → arquivo → destino (score)` — impresso no seed. */
  report: string[];
  warnings: string[];
}

/** Segmentos que realmente têm foto de PRODUTO no plano. */
export function demoMediaProductSegments(plan: DemoMediaPlan): Set<BusinessSegment> {
  return new Set(
    plan.businesses
      .filter(item => item.productImages.length > 0)
      .map(item => item.segment),
  );
}

export interface DemoMediaPlanInput {
  files: DemoMediaFiles;
  /** Manifest COMPLETO (o filtro `--only` é aplicado na escrita, aqui não). */
  businesses: DemoShowcaseManifestBusiness[];
  productsFor: (
    business: DemoShowcaseManifestBusiness,
  ) => Array<{ name: string; matchNames?: readonly string[] }>;
  servicesFor: (business: DemoShowcaseManifestBusiness) => Array<{ name: string; price: number }>;
  now?: Date;
}

function galleryCreatedAt(now: Date, businessId: string, index: number): Date {
  // 1ª foto = agora; cada foto seguinte volta 1–2 dias (hash determinístico).
  let daysBack = 0;
  for (let cursor = 1; cursor <= index; cursor += 1) {
    const hash = parseInt(
      demoShowcaseFingerprint(`demo-showcase:gallery-gap:${businessId}:${cursor}`).slice(0, 2),
      16,
    );
    daysBack += 1 + (hash % 2);
  }
  return new Date(now.getTime() - daysBack * 24 * 60 * 60 * 1000);
}

/**
 * Monta o plano completo. Lança `Error` listando TODOS os problemas (pastas
 * desconhecidas, arquivos sem produto, pareamentos ambíguos) — nada é
 * resolvido por sorte.
 */
export function planDemoMedia(input: DemoMediaPlanInput): DemoMediaPlan {
  const { files, businesses } = input;
  const now = input.now ?? new Date();
  const errors: string[] = [];
  const warnings: string[] = [];
  const report: string[] = [];

  const folderKeys = new Set<string>();
  for (const entry of [...files.products, ...files.posts]) {
    if (entry.folder === "") {
      errors.push(`arquivo fora de pasta de segmento: ${entry.fileName}`);
      continue;
    }
    const key = normalizeMediaFolder(entry.folder);
    if (folderKeys.has(key)) continue;
    folderKeys.add(key);
    if (!demoMediaSegmentForFolder(entry.folder)) {
      errors.push(`pasta sem segmento conhecido: "${entry.folder}"`);
    }
  }

  // Segmento → negócio: só os segmentos COM ARQUIVO importam (o manifest tem
  // dois negócios em HOME_SERVICES, mas nenhum deles tem pasta de mídia).
  const businessBySegment = new Map<BusinessSegment, DemoShowcaseManifestBusiness[]>();
  for (const business of businesses) {
    const bucket = businessBySegment.get(business.segmento) ?? [];
    bucket.push(business);
    businessBySegment.set(business.segmento, bucket);
  }
  const resolveBusinessForSegment = (
    segment: BusinessSegment,
    folderLabel: string,
  ): DemoShowcaseManifestBusiness | null => {
    const candidates = businessBySegment.get(segment) ?? [];
    if (candidates.length === 0) {
      errors.push(`pasta "${folderLabel}": nenhum negócio do manifest no segmento ${segment}`);
      return null;
    }
    if (candidates.length > 1) {
      errors.push(
        `pasta "${folderLabel}": segmento ${segment} com ${candidates.length} negócios no manifest ` +
          `(${candidates.map(item => item.id).join(", ")}) — sem como escolher`,
      );
      return null;
    }
    return candidates[0];
  };

  const plans: DemoMediaBusinessPlan[] = [];
  const segmentFolders = [...folderKeys].sort();
  for (const folderKey of segmentFolders) {
    const folderEntry = [...files.products, ...files.posts].find(
      entry => entry.folder !== "" && normalizeMediaFolder(entry.folder) === folderKey,
    );
    const segment = demoMediaSegmentForFolder(folderEntry?.folder ?? folderKey);
    if (!segment) continue; // já reportado acima
    const business = resolveBusinessForSegment(segment, folderEntry?.folder ?? folderKey);
    if (!business) continue;

    const productFiles = files.products
      .filter(entry => entry.folder !== "" && normalizeMediaFolder(entry.folder) === folderKey)
      .sort(compareDemoMediaFiles);
    const postFiles = files.posts
      .filter(entry => entry.folder !== "" && normalizeMediaFolder(entry.folder) === folderKey)
      .sort(compareDemoMediaFiles);

    const plan: DemoMediaBusinessPlan = {
      businessId: business.id,
      segment,
      folder: folderEntry?.folder ?? folderKey,
      productImages: [],
      photos: [],
      postPhotoIndexes: [],
    };

    if (productFiles.length > 0) {
      const products = input.productsFor(business);
      const assignment = assignDemoMediaProducts(plan.folder, productFiles, products);
      report.push(...assignment.report);
      errors.push(...assignment.errors);
      warnings.push(...assignment.warnings);
      for (const match of assignment.matches) {
        const file = productFiles[match.fileIndex];
        const product = products[match.productIndex];
        plan.productImages.push({
          productIndex: match.productIndex,
          productName: product.name,
          file,
          score: match.score,
        });
      }
      const matchedIndexes = new Set(plan.productImages.map(image => image.productIndex));
      for (const [index, product] of products.entries()) {
        if (matchedIndexes.has(index)) continue;
        // BLOCO B: produto sem imagem é ERRO — um segmento que recebe a fase
        // de mídia precisa da foto de TODOS os seus produtos.
        errors.push(
          `products/${plan.folder}: produto sem imagem — "${product.name}" (${business.id})`,
        );
      }
    }

    if (postFiles.length > 0 || productFiles.length > 0) {
      const services = input.servicesFor(business);
      const usable = postFiles.slice(0, DEMO_MEDIA_GALLERY_MAX_PHOTOS);
      if (postFiles.length > usable.length) {
        warnings.push(
          `posts/${plan.folder}: ${postFiles.length} fotos, galeria limitada a ` +
            `${DEMO_MEDIA_GALLERY_MAX_PHOTOS} — ignoradas: ` +
            postFiles
              .slice(usable.length)
              .map(file => file.fileName)
              .join(", "),
        );
      }
      // BLOCO C: menos de 2 fotos é ERRO — não existe galeria coerente com
      // um post só. Toda pasta que participa da fase precisa de fotos.
      if (usable.length < DEMO_MEDIA_GALLERY_MIN_PHOTOS) {
        errors.push(
          `posts/${plan.folder}: menos de ${DEMO_MEDIA_GALLERY_MIN_PHOTOS} fotos ` +
            `(${usable.length}) — a galeria exige de ${DEMO_MEDIA_GALLERY_MIN_PHOTOS} a ` +
            `${DEMO_MEDIA_GALLERY_POSTS_MAX} posts publicados`,
        );
      } else {
        usable.forEach((file, index) => {
          const resolution = resolveDemoMediaService(file.fileName, services);
          const service = resolution.match;
          const photo: DemoMediaGalleryPhoto = {
            index,
            // `index` é a posição do `fileKey` na ordenação estável da pasta:
            // a identidade da linha deriva do NOME normalizado do arquivo.
            fileKey: demoMediaPhotoFileKey(file.fileName),
            file,
            createdAt: galleryCreatedAt(now, business.id, index),
            serviceName: service?.name ?? null,
            title: service?.name ?? null,
            priceCents: service ? Math.round(service.price * 100) : null,
          };
          plan.photos.push(photo);
          report.push(
            `posts/${plan.folder} → ${file.fileName} → ` +
              (service
                ? `${service.name} (R$ ${(service.price * 100).toFixed(0)} ct, nome completo)`
                : resolution.tiedNames.length > 0
                  ? `sem serviço (title/priceCents = null; empate de nome: ${resolution.tiedNames.join(", ")})`
                  : "sem serviço (title/priceCents = null)"),
          );
        });
        // BLOCO C: `min(4, fotos)` — 2–4 posts quando há fotos suficientes.
        const postCount = Math.min(DEMO_MEDIA_GALLERY_POSTS_MAX, plan.photos.length);
        plan.postPhotoIndexes = Array.from({ length: postCount }, (_, index) => index);
      }
    }

    if (plan.productImages.length > 0 || plan.photos.length > 0) plans.push(plan);
  }

  if (errors.length > 0) {
    throw new Error(`Plano de mídia inválido (${errors.length} problema(s)):\n  - ${errors.join("\n  - ")}`);
  }

  return { businesses: plans, report, warnings };
}

// ─── Processamento (sharp → WebP) ────────────────────────────────────────────

export interface DemoMediaProcessedImage {
  buffer: Buffer;
  mimeType: string;
  size: number;
}

/**
 * Foto de PRODUTO: WebP ≤1200 px no lado maior, qualidade 82, ≤
 * `POST_MEDIA_MAX_BYTES`. `outputFile` (opcional) recebe uma cópia em
 * `tmp/demo-showcase-images/` — nenhum processado é gravado no repositório.
 */
export async function processDemoMediaProductImage(
  absolutePath: string,
  outputFile?: string,
): Promise<DemoMediaProcessedImage> {
  const result = await sharp(absolutePath)
    .rotate()
    .resize({
      width: DEMO_MEDIA_PRODUCT_MAX_SIDE,
      height: DEMO_MEDIA_PRODUCT_MAX_SIDE,
      fit: "inside",
      withoutEnlargement: true,
    })
    .webp({ quality: DEMO_MEDIA_PRODUCT_QUALITY, effort: 4 })
    .toBuffer({ resolveWithObject: true });

  if (result.data.byteLength > POST_MEDIA_MAX_BYTES) {
    throw new Error(
      `Imagem de produto processada excede ${POST_MEDIA_MAX_BYTES} bytes: ${absolutePath} ` +
        `(${result.data.byteLength} bytes)`,
    );
  }
  if (outputFile) await writeProcessedMediaCopy(outputFile, result.data);
  return { buffer: result.data, mimeType: "image/webp", size: result.data.byteLength };
}

/** Foto de POST/galeria: WebP ≤2000 px de largura, ≤ `POST_MEDIA_MAX_BYTES`. */
export async function processDemoMediaPostImage(
  absolutePath: string,
  outputFile?: string,
): Promise<DemoMediaProcessedImage> {
  const result = await sharp(absolutePath)
    .rotate()
    .resize({ width: DEMO_MEDIA_POST_MAX_WIDTH, fit: "inside", withoutEnlargement: true })
    .webp({ quality: DEMO_MEDIA_POST_QUALITY, effort: 4 })
    .toBuffer({ resolveWithObject: true });

  if (result.data.byteLength > POST_MEDIA_MAX_BYTES) {
    throw new Error(
      `Imagem de post processada excede ${POST_MEDIA_MAX_BYTES} bytes: ${absolutePath} ` +
        `(${result.data.byteLength} bytes)`,
    );
  }
  if (outputFile) await writeProcessedMediaCopy(outputFile, result.data);
  return { buffer: result.data, mimeType: "image/webp", size: result.data.byteLength };
}

async function writeProcessedMediaCopy(outputFile: string, data: Buffer): Promise<void> {
  await mkdir(path.dirname(outputFile), { recursive: true });
  await writeFile(outputFile, data);
}
