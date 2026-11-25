import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import sharp, { type Metadata } from "sharp";

/** Slugs canonicos dos 23 segmentos de DesignSpec. */
export const STOCK_SEGMENT_SLUGS = [
  "barbershop",
  "hair-salon",
  "beauty-studio",
  "nail-studio",
  "lash-brow-studio",
  "aesthetics",
  "spa",
  "petshop",
  "makeup-studio",
  "physiotherapy",
  "nutrition",
  "psychotherapy",
  "veterinary",
  "car-wash",
  "auto-repair",
  "photo-studio",
  "tattoo-piercing",
  "coaching",
  "private-classes",
  "tech-support",
  "home-services",
  "law-firm",
  "other",
] as const;

export const STOCK_VARIANTS = ["a", "b", "c"] as const;
export const EXPECTED_STOCK_COUNT = STOCK_SEGMENT_SLUGS.length * STOCK_VARIANTS.length;
export const EXPECTED_STOCK_KEYS = STOCK_SEGMENT_SLUGS.flatMap((segment) =>
  STOCK_VARIANTS.map((variant) => `${segment}-${variant}`),
);
export const EXPECTED_STOCK_FILES: Readonly<Record<string, string>> = Object.freeze(
  Object.fromEntries(EXPECTED_STOCK_KEYS.map((key) => [key, `${key}.jpg`])),
);

export const STOCK_IMAGE_WIDTH = 1080;
export const STOCK_IMAGE_HEIGHT = 1350;
export const STOCK_MANIFEST_VERSION = 2;
export const STOCK_MANIFEST_FILENAME = "manifest.json";
export const STOCK_ORIGIN = "procedural-v2" as const;
export const CANONICAL_STOCK_RELATIVE_DIRECTORY = path.join(
  "src",
  "modules",
  "posts",
  "templates",
  "assets",
  "stocks",
  "gen",
);

/**
 * Detector do mosaico procedural legado.
 *
 * Cada bloco de 32 px usa a media de uma janela interna 8x8. O valor evita
 * que um unico pixel de um icone contamine a media e torna a calibracao
 * estavel entre JPEG. Para cada par de blocos vizinhos (horizontal/vertical),
 * mede-se o salto absoluto de luminancia media. O stock e reprovado quando
 * mais de 25% dos pares ultrapassa 6 niveis de luminancia (0..255).
 *
 * Calibracao nos 69 arquivos do pacote `procedural-v2` e nos 69 legados:
 *   - novo: min 7,06%, mediana 10,22%, max 19,21% dos pares acima de 6;
 *   - legado: min 25,29%, mediana 31,40%, max 66,98% dos pares acima de 6.
 * Portanto, o limite de 25% separa os dois conjuntos com folga.
 */
export const STOCK_MOSAIC_BLOCK_SIZE = 32;
export const STOCK_MOSAIC_SAMPLE_GRID_SIZE = 8;
export const STOCK_MOSAIC_LUMINANCE_THRESHOLD = 6;
export const STOCK_MOSAIC_MAX_NEIGHBOR_RATIO = 0.25;

/**
 * Limites de integridade do arquivo, sem depender de uma tolerancia visual.
 * O minimo evita JPEG truncado/pequeno demais; o maximo evita consumo
 * desproporcional de memoria durante a decodificacao.
 */
export const MIN_STOCK_IMAGE_BYTES = 1024;
export const MAX_STOCK_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_STOCK_INPUT_PIXELS = 4_000_000;

export type StockVariant = (typeof STOCK_VARIANTS)[number];

export type StockManifestEntry = {
  /** Nome canonico do arquivo no diretorio de stock. */
  name: string;
  sha256: string;
  bytes: number;
  /** Origem editorial/procedural do arquivo; nunca uma fonte de fotos. */
  origin: typeof STOCK_ORIGIN;
};

export type StockManifest = {
  version: number;
  width: number;
  height: number;
  entries: StockManifestEntry[];
};

export type StockMosaicMeasurement = {
  /** Fracao de pares vizinhos com salto acima do limiar. */
  ratio: number;
  jumpedNeighbors: number;
  totalNeighbors: number;
  maxLuminanceJump: number;
  luminanceThreshold: number;
};

export type StockFileInspection = {
  directory: string;
  ok: boolean;
  errors: string[];
  manifest?: StockManifest;
  uniqueSha256: number;
  mosaic: {
    maxRatio: number;
    averageRatio: number;
    measurements: Record<string, StockMosaicMeasurement>;
  };
};

export type StockDirectoryValidation = {
  directory: string;
  ok: boolean;
  errors: string[];
  manifestErrors: string[];
  expectedManifest?: StockManifest;
  mosaic?: StockFileInspection["mosaic"];
};

export class StockValidationError extends Error {
  readonly errors: string[];

  constructor(errors: string[]) {
    super(`Validacao do stock falhou:\n- ${errors.join("\n- ")}`);
    this.name = "StockValidationError";
    this.errors = errors;
  }
}

/** Caminho canonico de stock relativo a raiz do backend. */
export function canonicalStockDirectory(backendRoot = process.cwd()): string {
  return path.resolve(backendRoot, CANONICAL_STOCK_RELATIVE_DIRECTORY);
}

function sha256(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function expectedEntry(key: string): StockManifestEntry {
  return {
    name: EXPECTED_STOCK_FILES[key]!,
    sha256: "",
    bytes: 0,
    origin: STOCK_ORIGIN,
  };
}

function inspectDirectoryEntries(directory: string): {
  names: Set<string>;
  errors: string[];
} {
  const errors: string[] = [];
  if (!existsSync(directory)) {
    return { names: new Set(), errors: [`Diretorio de stock inexistente: ${directory}`] };
  }

  try {
    const stat = lstatSync(directory);
    if (!stat.isDirectory()) {
      return { names: new Set(), errors: [`Caminho de stock nao e um diretorio: ${directory}`] };
    }

    const dirents = readdirSync(directory, { withFileTypes: true });
    const names = new Set<string>();
    for (const dirent of dirents) {
      names.add(dirent.name);
      const allowed =
        dirent.name === STOCK_MANIFEST_FILENAME ||
        Object.values(EXPECTED_STOCK_FILES).includes(dirent.name);
      if (!allowed) {
        errors.push(`Arquivo inesperado no diretorio de stock: ${dirent.name}`);
        continue;
      }
      if (dirent.isSymbolicLink()) {
        errors.push(`Link simbolico nao permitido no diretorio de stock: ${dirent.name}`);
        continue;
      }
      if (!dirent.isFile()) {
        errors.push(`Entrada nao regular no diretorio de stock: ${dirent.name}`);
      }
    }
    return { names, errors };
  } catch (error) {
    return {
      names: new Set(),
      errors: [
        `Falha ao listar diretorio de stock ${directory}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      ],
    };
  }
}

/**
 * Mede saltos de luminancia entre blocos vizinhos de 32 px.
 *
 * Cada bloco e amostrado numa grade interna 8x8. O detector e deterministico,
 * nao grava imagem e nao depende de banco de fotos.
 */
export async function measureStockMosaic(buffer: Buffer): Promise<StockMosaicMeasurement> {
  const { data, info } = await sharp(buffer, {
    failOn: "error",
    limitInputPixels: MAX_STOCK_INPUT_PIXELS,
  })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const width = info.width;
  const height = info.height;
  const columns = Math.ceil(width / STOCK_MOSAIC_BLOCK_SIZE);
  const rows = Math.ceil(height / STOCK_MOSAIC_BLOCK_SIZE);
  const sampleOffset = Math.floor(
    (STOCK_MOSAIC_BLOCK_SIZE - STOCK_MOSAIC_SAMPLE_GRID_SIZE) / 2,
  );
  const luminance: Array<number | null> = [];

  for (let blockY = 0; blockY < rows; blockY += 1) {
    for (let blockX = 0; blockX < columns; blockX += 1) {
      const startX = blockX * STOCK_MOSAIC_BLOCK_SIZE + sampleOffset;
      const startY = blockY * STOCK_MOSAIC_BLOCK_SIZE + sampleOffset;
      let sum = 0;
      let count = 0;
      for (let y = startY; y < Math.min(height, startY + STOCK_MOSAIC_SAMPLE_GRID_SIZE); y += 1) {
        for (let x = startX; x < Math.min(width, startX + STOCK_MOSAIC_SAMPLE_GRID_SIZE); x += 1) {
          sum += data[y * width + x] ?? 0;
          count += 1;
        }
      }
      // A janela interna precisa estar inteira. Blocos parciais da borda não
      // recebem luminancia artificial: suas arestas contam no denominador,
      // mas nao podem representar um salto medido.
      luminance.push(
        count === STOCK_MOSAIC_SAMPLE_GRID_SIZE * STOCK_MOSAIC_SAMPLE_GRID_SIZE
          ? sum / count
          : null,
      );
    }
  }

  let jumpedNeighbors = 0;
  let totalNeighbors = 0;
  let maxLuminanceJump = 0;
  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < columns; x += 1) {
      const index = y * columns + x;
      const current = luminance[index];
      if (x + 1 < columns) {
        const right = luminance[index + 1];
        totalNeighbors += 1;
        if (current !== null && right !== null) {
          const jump = Math.abs(current - right);
          maxLuminanceJump = Math.max(maxLuminanceJump, jump);
          if (jump > STOCK_MOSAIC_LUMINANCE_THRESHOLD) jumpedNeighbors += 1;
        }
      }
      if (y + 1 < rows) {
        const below = luminance[index + columns];
        totalNeighbors += 1;
        if (current !== null && below !== null) {
          const jump = Math.abs(current - below);
          maxLuminanceJump = Math.max(maxLuminanceJump, jump);
          if (jump > STOCK_MOSAIC_LUMINANCE_THRESHOLD) jumpedNeighbors += 1;
        }
      }
    }
  }

  return {
    ratio: totalNeighbors > 0 ? jumpedNeighbors / totalNeighbors : 0,
    jumpedNeighbors,
    totalNeighbors,
    maxLuminanceJump,
    luminanceThreshold: STOCK_MOSAIC_LUMINANCE_THRESHOLD,
  };
}

/**
 * Valida somente os 69 JPEG e constroi o manifesto canonico a partir deles.
 * Nenhum arquivo de imagem e criado, transformado ou gravado por esta funcao.
 */
export async function inspectStockFiles(directory: string): Promise<StockFileInspection> {
  const absoluteDirectory = path.resolve(directory);
  const { names, errors } = inspectDirectoryEntries(absoluteDirectory);
  const entries: StockManifestEntry[] = [];
  const shaOwners = new Map<string, string>();
  const measurements: Record<string, StockMosaicMeasurement> = {};

  for (const key of EXPECTED_STOCK_KEYS) {
    const name = EXPECTED_STOCK_FILES[key]!;
    if (!names.has(name)) {
      errors.push(`Arquivo de stock ausente: ${name}`);
      continue;
    }

    const filePath = path.join(absoluteDirectory, name);
    try {
      const stat = lstatSync(filePath);
      if (!stat.isFile()) {
        errors.push(`Stock nao e um arquivo regular: ${name}`);
        continue;
      }

      const bytes = readFileSync(filePath);
      if (bytes.length !== stat.size) {
        errors.push(`${name}: tamanho mudando durante a leitura`);
      }
      if (bytes.length < MIN_STOCK_IMAGE_BYTES || bytes.length > MAX_STOCK_IMAGE_BYTES) {
        errors.push(
          `${name}: ${bytes.length} bytes fora do intervalo sane (${MIN_STOCK_IMAGE_BYTES}..${MAX_STOCK_IMAGE_BYTES})`,
        );
      }
      if (bytes.length < 3 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) {
        errors.push(`${name}: assinatura JPEG invalida`);
      }

      let metadata: Metadata;
      try {
        metadata = await sharp(bytes, {
          failOn: "error",
          limitInputPixels: MAX_STOCK_INPUT_PIXELS,
        }).metadata();
      } catch (error) {
        errors.push(`${name}: JPEG ilegivel (${error instanceof Error ? error.message : String(error)})`);
        continue;
      }
      if (metadata.format !== "jpeg") {
        errors.push(`${name}: formato ${metadata.format ?? "desconhecido"}; esperado jpeg`);
      }
      if (metadata.width !== STOCK_IMAGE_WIDTH || metadata.height !== STOCK_IMAGE_HEIGHT) {
        errors.push(
          `${name}: ${metadata.width ?? "?"}x${metadata.height ?? "?"}; esperado ${STOCK_IMAGE_WIDTH}x${STOCK_IMAGE_HEIGHT}`,
        );
      }

      let mosaic: StockMosaicMeasurement;
      try {
        mosaic = await measureStockMosaic(bytes);
      } catch (error) {
        errors.push(`${name}: mosaico indisponivel (${error instanceof Error ? error.message : String(error)})`);
        continue;
      }
      measurements[name] = mosaic;
      if (mosaic.ratio > STOCK_MOSAIC_MAX_NEIGHBOR_RATIO) {
        errors.push(
          `${name}: mosaico detectado (${(mosaic.ratio * 100).toFixed(2)}% dos vizinhos acima de ${STOCK_MOSAIC_LUMINANCE_THRESHOLD}; maximo ${STOCK_MOSAIC_MAX_NEIGHBOR_RATIO * 100}%)`,
        );
      }

      const digest = sha256(bytes);
      const shaOwner = shaOwners.get(digest);
      if (shaOwner) {
        errors.push(`${name}: SHA-256 duplicado de ${shaOwner}`);
      } else {
        shaOwners.set(digest, name);
      }

      entries.push({
        ...expectedEntry(key),
        sha256: digest,
        bytes: bytes.length,
      });
    } catch (error) {
      errors.push(`${name}: falha de leitura (${error instanceof Error ? error.message : String(error)})`);
    }
  }

  if (shaOwners.size !== EXPECTED_STOCK_COUNT) {
    errors.push(`SHA-256 global de stock: ${shaOwners.size}/${EXPECTED_STOCK_COUNT} unicos`);
  }

  const ratios = Object.values(measurements).map((measurement) => measurement.ratio);
  const mosaic = {
    maxRatio: ratios.length > 0 ? Math.max(...ratios) : 0,
    averageRatio:
      ratios.length > 0 ? ratios.reduce((sum, ratio) => sum + ratio, 0) / ratios.length : 0,
    measurements,
  };
  const ok = errors.length === 0 && entries.length === EXPECTED_STOCK_COUNT;
  return {
    directory: absoluteDirectory,
    ok,
    errors,
    manifest: ok
      ? {
          version: STOCK_MANIFEST_VERSION,
          width: STOCK_IMAGE_WIDTH,
          height: STOCK_IMAGE_HEIGHT,
          entries,
        }
      : undefined,
    uniqueSha256: shaOwners.size,
    mosaic,
  };
}

/** Serializacao estavel, sem timestamp ou caminho absoluto. */
export function serializeStockManifest(manifest: StockManifest): string {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

/**
 * Compara o manifesto existente com o manifesto derivado dos arquivos.
 * A ordem das 69 entradas tambem faz parte do contrato deterministico.
 */
export function compareStockManifest(actual: unknown, expected: StockManifest): string[] {
  const errors: string[] = [];
  if (!isRecord(actual)) {
    return ["Manifesto de stock invalido: objeto JSON esperado"];
  }

  const allowedTopLevel = new Set(["version", "width", "height", "entries"]);
  for (const key of Object.keys(actual)) {
    if (!allowedTopLevel.has(key)) errors.push(`Manifesto de stock: campo inesperado ${key}`);
  }
  if (actual.version !== expected.version) {
    errors.push(`Manifesto de stock: version ${String(actual.version)}; esperado ${expected.version}`);
  }
  if (actual.width !== expected.width) {
    errors.push(`Manifesto de stock: width ${String(actual.width)}; esperado ${expected.width}`);
  }
  if (actual.height !== expected.height) {
    errors.push(`Manifesto de stock: height ${String(actual.height)}; esperado ${expected.height}`);
  }
  if (!Array.isArray(actual.entries)) {
    errors.push("Manifesto de stock: entries deve ser um array");
    return errors;
  }
  if (actual.entries.length !== expected.entries.length) {
    errors.push(`Manifesto de stock: ${actual.entries.length} entradas; esperado ${expected.entries.length}`);
  }

  const allowedEntryFields = new Set(["name", "sha256", "bytes", "origin"]);
  for (let index = 0; index < expected.entries.length; index += 1) {
    const actualEntry = actual.entries[index];
    const expectedEntry = expected.entries[index]!;
    if (!isRecord(actualEntry)) {
      errors.push(`Manifesto de stock: entrada ${index} invalida`);
      continue;
    }
    for (const key of Object.keys(actualEntry)) {
      if (!allowedEntryFields.has(key)) {
        errors.push(`${expectedEntry.name}: campo inesperado no manifesto ${key}`);
      }
    }
    for (const [field, expectedValue] of Object.entries(expectedEntry)) {
      if (!Object.is(actualEntry[field], expectedValue)) {
        errors.push(
          `${expectedEntry.name}: ${field} ${JSON.stringify(actualEntry[field])}; esperado ${JSON.stringify(expectedValue)}`,
        );
      }
    }
  }
  return errors;
}

function readManifestFile(directory: string): { value?: unknown; errors: string[] } {
  const manifestPath = path.join(directory, STOCK_MANIFEST_FILENAME);
  if (!existsSync(manifestPath)) {
    return { errors: [`Manifesto de stock ausente: ${manifestPath}`] };
  }
  try {
    const stat = lstatSync(manifestPath);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      return { errors: [`Manifesto de stock deve ser um arquivo regular: ${manifestPath}`] };
    }
    return { value: JSON.parse(readFileSync(manifestPath, "utf8")) as unknown, errors: [] };
  } catch (error) {
    return {
      errors: [
        `Manifesto de stock ilegivel ${manifestPath}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      ],
    };
  }
}

/**
 * Validacao fail-closed completa: arquivos + manifesto existente. O manifesto
 * esperado e sempre derivado dos bytes em disco, nunca do manifesto antigo.
 */
export async function validateStockDirectory(
  directory: string,
  options: { manifestRequired?: boolean } = {},
): Promise<StockDirectoryValidation> {
  const absoluteDirectory = path.resolve(directory);
  const inspection = await inspectStockFiles(absoluteDirectory);
  const errors = [...inspection.errors];
  const manifestErrors: string[] = [];

  if (inspection.manifest) {
    const existing = readManifestFile(absoluteDirectory);
    manifestErrors.push(...existing.errors);
    if (existing.value !== undefined) {
      manifestErrors.push(...compareStockManifest(existing.value, inspection.manifest));
    }
  } else if (options.manifestRequired !== false) {
    manifestErrors.push(`Manifesto de stock ausente: ${path.join(absoluteDirectory, STOCK_MANIFEST_FILENAME)}`);
  }

  return {
    directory: absoluteDirectory,
    ok: errors.length === 0 && manifestErrors.length === 0,
    errors,
    manifestErrors,
    expectedManifest: inspection.manifest,
    mosaic: inspection.mosaic,
  };
}

/**
 * Reescreve somente `manifest.json`, depois de validar todos os JPEG.
 * A troca do manifesto e atomica; imagens nunca sao apagadas, movidas ou
 * transformadas.
 */
export async function writeCanonicalStockManifest(directory: string): Promise<StockManifest> {
  const absoluteDirectory = path.resolve(directory);
  const inspection = await inspectStockFiles(absoluteDirectory);
  if (!inspection.ok || !inspection.manifest) {
    throw new StockValidationError(inspection.errors);
  }

  const manifest = inspection.manifest;
  const target = path.join(absoluteDirectory, STOCK_MANIFEST_FILENAME);
  const temporary = path.join(
    absoluteDirectory,
    `.${STOCK_MANIFEST_FILENAME}.${process.pid}.${randomUUID()}.tmp`,
  );
  try {
    writeFileSync(temporary, serializeStockManifest(manifest), {
      encoding: "utf8",
      flag: "wx",
    });
    renameSync(temporary, target);
  } catch (error) {
    if (existsSync(temporary)) unlinkSync(temporary);
    throw error;
  }
  return manifest;
}

/** Garante que o diretorio de destino pode receber apenas o manifesto. */
export function ensureStockDirectory(directory: string): void {
  if (!existsSync(directory)) {
    mkdirSync(directory, { recursive: true });
    return;
  }
  const stat = lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error(`Destino de stock invalido: ${directory}`);
  }
}
