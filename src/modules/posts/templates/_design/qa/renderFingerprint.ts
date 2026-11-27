import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

/**
 * Versão do contrato de fingerprint do renderer.
 *
 * Alterar a lista de entradas ou o algoritmo exige incrementar este valor.
 * O valor impede que um relatório produzido sob uma regra diferente seja
 * aceito apenas porque o hash por acaso coincide.
 */
export const RENDER_IMPLEMENTATION_FINGERPRINT_VERSION = 1;

export type RenderImplementationFingerprint = {
  version: number;
  sha256: string;
  fileCount: number;
  node: string;
  platform: string;
};

type FingerprintTree = {
  /** Caminho relativo à raiz do backend. */
  path: string;
  /** Quando presente, restringe os arquivos incluídos. */
  include?: (relativePath: string) => boolean;
};

const SOURCE_TREES: FingerprintTree[] = [
  {
    path: "src/modules/posts/templates/_design",
    include: (relativePath) =>
      (relativePath.endsWith(".ts") && !relativePath.endsWith(".spec.ts")) ||
      relativePath === "qa/legacy-design-baseline-v4.json",
  },
  {
    path: "src/modules/posts/templates/_engine",
    include: (relativePath) =>
      relativePath.endsWith(".ts") && !relativePath.endsWith(".spec.ts"),
  },
  {
    path: "src/modules/posts/templates/_shared",
    include: (relativePath) =>
      relativePath.endsWith(".ts") && !relativePath.endsWith(".spec.ts"),
  },
  {
    path: "src/shared/infra/worker",
    include: (relativePath) =>
      relativePath.endsWith(".ts") && !relativePath.endsWith(".spec.ts"),
  },
  {
    path: "src/shared/segments",
    include: (relativePath) =>
      (relativePath.endsWith(".ts") && !relativePath.endsWith(".spec.ts")) ||
      relativePath === "segmentParity.json",
  },
  {
    path: "scripts/posts",
    include: (relativePath) =>
      ["qa-designs.ts", "qa-policy.ts", "qa-metrics.ts", "stock-assets.ts"].includes(
        relativePath,
      ),
  },
];

const FILE_TREES = [
  "src/modules/posts/templates/assets/fonts",
  "src/modules/posts/templates/assets/stocks/gen",
  "package-lock.json",
];

function listRegularFiles(root: string, relativeBase = ""): string[] {
  const absolute = path.join(root, relativeBase);
  let stat;
  try {
    stat = lstatSync(absolute);
  } catch {
    return [];
  }
  if (stat.isSymbolicLink()) return [];
  if (stat.isFile()) return [relativeBase];
  if (!stat.isDirectory()) return [];

  return readdirSync(absolute)
    .sort()
    .flatMap((entry) => listRegularFiles(root, path.join(relativeBase, entry)));
}

function defaultBackendRoot(): string {
  const fromModule = path.resolve(__dirname, "../../../../../..");
  if (existsSync(path.join(fromModule, "package.json"))) return fromModule;
  return process.cwd();
}

/**
 * Fingerprint do código, dos assets e do ambiente que produzem os renders.
 *
 * O catálogo tem seu próprio fingerprint de metadados. Este fingerprint
 * complementar liga o relatório ao gerador efetivamente usado: resolver,
 * layouts, primitivas, motor, fontes, stocks, worker, QA e versões exatas das
 * dependências. Nenhuma imagem é aberta visualmente; apenas bytes e metadados
 * são lidos.
 */
export function computeRenderImplementationFingerprint(
  backendRoot = defaultBackendRoot(),
): RenderImplementationFingerprint {
  const entries: Array<{ path: string; bytes: Buffer }> = [];

  for (const tree of SOURCE_TREES) {
    const root = path.join(backendRoot, tree.path);
    for (const relativePath of listRegularFiles(root)) {
      if (tree.include && !tree.include(relativePath)) continue;
      const absolute = path.join(root, relativePath);
      entries.push({
        path: path.posix.join(tree.path, relativePath.split(path.sep).join("/")),
        bytes: readFileSync(absolute),
      });
    }
  }

  for (const relativePath of FILE_TREES) {
    const absolute = path.join(backendRoot, relativePath);
    for (const child of listRegularFiles(absolute)) {
      const joined = child
        ? `${relativePath}/${child.split(path.sep).join("/")}`
        : relativePath;
      entries.push({ path: joined, bytes: readFileSync(path.join(absolute, child)) });
    }
  }

  entries.sort((left, right) => left.path.localeCompare(right.path));
  const hash = createHash("sha256");
  hash.update(`version:${RENDER_IMPLEMENTATION_FINGERPRINT_VERSION}\n`);
  hash.update(`node:${process.version}\n`);
  hash.update(`platform:${process.platform}:${process.arch}\n`);
  for (const entry of entries) {
    hash.update(`path:${entry.path}\n`);
    hash.update(`bytes:${entry.bytes.length}\n`);
    hash.update(entry.bytes);
    hash.update("\n");
  }

  return {
    version: RENDER_IMPLEMENTATION_FINGERPRINT_VERSION,
    sha256: hash.digest("hex"),
    fileCount: entries.length,
    node: process.version,
    platform: `${process.platform}:${process.arch}`,
  };
}
