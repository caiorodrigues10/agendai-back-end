/**
 * Gera o catálogo público de designs de forma monotônica e fail-closed.
 *
 * Uso:
 *   npx tsx scripts/posts/build-catalog.ts \
 *     --qa-report tmp/design-qa/report.json \
 *     --failed tmp/design-qa/failed-designs.json
 *
 * Entradas já publicadas são preservadas na ordem, com os mesmos campos e
 * o mesmo `status`. Somente identidades `key@version` ainda ausentes podem ser
 * anexadas, sempre como `draft`. A promoção para `active` exige um artefato
 * de aprovação visual separado e não é feita por este script.
 */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import {
  buildCatalogCandidate,
  type CatalogCandidate,
} from "../../src/modules/posts/templates/_design/catalogPlan";
import { mergeCatalogMonotonic } from "../../src/modules/posts/templates/_design/catalogMerge";
import { designSpecSchema, type DesignSpec } from "../../src/modules/posts/templates/_design/spec";
import {
  evaluateCatalogQa,
  EXPECTED_DESIGN_COUNT,
  type CatalogQaDecision,
} from "./qa-policy";

const ROOT = process.cwd();
const OUTPUT = path.join(
  ROOT,
  "src/modules/posts/templates/_design/catalog.generated.json",
);

function argValue(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  if (index < 0) return undefined;
  const value = process.argv[index + 1];
  return value && !value.startsWith("--") ? value : undefined;
}

function readQaState(): CatalogQaDecision {
  const reportArg = argValue("qa-report");
  const failedArg = argValue("failed");
  if (!reportArg || !failedArg) {
    return {
      trusted: false,
      failed: new Set(),
      coverage: "none",
      reason: "QA ausente: informe --qa-report e --failed",
    };
  }

  try {
    const reportPath = path.resolve(process.cwd(), reportArg);
    const failedPath = path.resolve(process.cwd(), failedArg);
    if (!existsSync(reportPath)) {
      return {
        trusted: false,
        failed: new Set(),
        coverage: "none",
        reason: `Relatório de QA inexistente: ${reportPath}`,
      };
    }
    if (!existsSync(failedPath)) {
      return {
        trusted: false,
        failed: new Set(),
        coverage: "none",
        reason: `Arquivo de falhas inexistente: ${failedPath}`,
      };
    }

    const report = JSON.parse(readFileSync(reportPath, "utf8")) as Record<
      string,
      unknown
    >;
    const failedFile = JSON.parse(readFileSync(failedPath, "utf8")) as {
      failedDesignKeys?: unknown;
    };
    return evaluateCatalogQa(report, failedFile);
  } catch (error) {
    return {
      trusted: false,
      failed: new Set(),
      coverage: "none",
      reason: `QA ilegível: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

function readPublishedCatalog(): { entries: DesignSpec[]; raw: string } {
  if (!existsSync(OUTPUT)) {
    throw new Error(`Catálogo publicado ausente: ${OUTPUT}`);
  }
  const raw = readFileSync(OUTPUT, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(
      `Catálogo publicado ilegível: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!Array.isArray(parsed)) {
    throw new Error("Catálogo publicado deve ser um array JSON");
  }
  const entries = parsed.map((entry) => designSpecSchema.parse(entry));
  return { entries, raw };
}

function candidateEntries(): CatalogCandidate[] {
  const candidate = buildCatalogCandidate();
  if (candidate.length !== EXPECTED_DESIGN_COUNT) {
    throw new Error(
      `Candidato deve ter ${EXPECTED_DESIGN_COUNT} designs; encontrado ${candidate.length}`,
    );
  }
  return candidate;
}

function main(): void {
  const dryRun = process.argv.includes("--dry-run");
  const published = readPublishedCatalog();
  const candidate = candidateEntries();
  const merged = mergeCatalogMonotonic(published.entries, candidate);

  if (merged.appended > 0) {
    const qa = readQaState();
    if (!qa.trusted || qa.coverage !== "full") {
      throw new Error(
        `[fail-closed] QA completo ausente ou inválido: ${qa.reason ?? "cobertura insuficiente"}`,
      );
    }
    if (qa.failed.size > 0) {
      throw new Error(
        `[fail-closed] QA reprovou ${qa.failed.size} design(s); nada será anexado`,
      );
    }
  }

  const output = `${JSON.stringify(merged.catalog, null, 2)}\n`;
  if (output === published.raw) {
    console.log(
      `Catálogo sem mudança: ${merged.catalog.length} designs (${merged.appended} anexados)`,
    );
    return;
  }
  if (dryRun) {
    console.log(
      `[dry-run] ${merged.catalog.length} designs; ${merged.appended} entrada(s) seriam anexadas como draft`,
    );
    return;
  }

  // Compare-and-swap simples: aborta se o catálogo mudou depois da leitura.
  if (readFileSync(OUTPUT, "utf8") !== published.raw) {
    throw new Error("Catálogo publicado mudou durante a geração; execute novamente");
  }

  mkdirSync(path.dirname(OUTPUT), { recursive: true });
  const temporary = `${OUTPUT}.${process.pid}.tmp`;
  writeFileSync(temporary, output, "utf8");
  if (readFileSync(OUTPUT, "utf8") !== published.raw) {
    throw new Error("Catálogo publicado mudou durante a gravação; arquivo temporário ignorado");
  }
  renameSync(temporary, OUTPUT);

  const active = merged.catalog.filter((design) => design.status === "active").length;
  const draft = merged.catalog.length - active;
  console.log(
    `Catálogo monotônico: ${merged.catalog.length} designs (${active} active, ${draft} draft); ${merged.appended} anexado(s)`,
  );
  console.log(`Arquivo: ${path.relative(ROOT, OUTPUT)}`);
}

main();
