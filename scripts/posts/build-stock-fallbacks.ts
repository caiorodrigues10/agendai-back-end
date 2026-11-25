/**
 * Preflight do conjunto canonico de 69 artes de apoio.
 *
 * O antigo gerador procedural (com mosaico e molduras herdadas) foi aposentado.
 * Este comando nao cria, transforma, move ou apaga JPEG. Ele apenas valida os
 * arquivos ja presentes e, no modo normal, reescreve `manifest.json` a partir
 * dos bytes em disco.
 *
 * Uso (a partir da raiz do backend):
 *   npx tsx scripts/posts/build-stock-fallbacks.ts
 *   npx tsx scripts/posts/build-stock-fallbacks.ts --check
 */
import path from "node:path";
import {
  canonicalStockDirectory,
  validateStockDirectory,
  writeCanonicalStockManifest,
  type StockManifest,
} from "./stock-assets";

export * from "./stock-assets";

type CliOptions = {
  check: boolean;
  help: boolean;
};

const BACKEND_ROOT = path.resolve(__dirname, "../..");
const CANONICAL_DIRECTORY = canonicalStockDirectory(BACKEND_ROOT);

function usage(): string {
  return [
    "Uso:",
    "  npx tsx scripts/posts/build-stock-fallbacks.ts [--check]",
    "",
    "Sem --check: valida os 69 JPEG e reescreve somente gen/manifest.json.",
    "--check: somente valida; exige manifesto identico ao derivado dos arquivos.",
  ].join("\n");
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = { check: false, help: false };
  for (const argument of argv) {
    if (argument === "--check") {
      options.check = true;
      continue;
    }
    if (argument === "--help" || argument === "-h") {
      options.help = true;
      continue;
    }
    throw new Error(`Argumento desconhecido: ${argument}\n${usage()}`);
  }
  return options;
}

function describeManifest(manifest: StockManifest): string {
  return `${manifest.entries.length} entradas, ${manifest.width}x${manifest.height}`;
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(usage());
    return;
  }

  if (options.check) {
    const result = await validateStockDirectory(CANONICAL_DIRECTORY, { manifestRequired: true });
    if (!result.ok) {
      const details = [...result.errors, ...result.manifestErrors];
      throw new Error(`Validacao fail-closed em ${CANONICAL_DIRECTORY}:\n- ${details.join("\n- ")}`);
    }
    console.log(`Stock valido: ${describeManifest(result.expectedManifest!)}`);
    console.log(
      `Mosaico: max ${(result.mosaic!.maxRatio * 100).toFixed(2)}% (limite ${25}%)`,
    );
    console.log(`Manifesto consistente: ${path.join(CANONICAL_DIRECTORY, "manifest.json")}`);
    return;
  }

  const manifest = await writeCanonicalStockManifest(CANONICAL_DIRECTORY);
  console.log(`Stock validado: ${describeManifest(manifest)}`);
  console.log(`Manifesto reescrito: ${path.join(CANONICAL_DIRECTORY, "manifest.json")}`);
}

if (typeof require !== "undefined" && require.main === module) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
