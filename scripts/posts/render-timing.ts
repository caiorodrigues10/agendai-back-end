/**
 * Medição SERIAL do tempo de render por design (Lote A + legado).
 *
 * Por que um script próprio: `qa-designs.ts` não registra duração por render e
 * roda com `POST_RENDER_TIMEOUT_MS=120000` e pool de até 4 workers. Aqui a
 * medição usa exatamente o contrato de produção — `POST_RENDER_TIMEOUT_MS=15000`
 * e `POST_RENDER_WORKERS=1` — sem nenhum outro processo pesado em paralelo.
 *
 * O que mede, para cada um dos 966 renders completos + 966 realistas:
 *   - `renderMs`: duração do render (a grandeza limitada pelo timeout de 15 s);
 *   - `buildMs`: montagem do spec (resolver + camadas), fora do timeout;
 *   - `attempts`: tentativas usadas (retry só acontece em `POST_RENDER_TIMEOUT`).
 *
 * Saída: `tmp/design-qa/timing.json` + resumo no stdout (p50/p95/máximo por
 * cohort × formato × perfil, 10 mais lentos e contagem de retries).
 *
 * Uso: npx tsx scripts/posts/render-timing.ts
 */
process.env.POST_RENDER_WORKERS ??= "1";
process.env.POST_RENDER_TIMEOUT_MS ??= "15000";

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { closePostRenderPool, renderPostSpec } from "../../src/shared/infra/worker/postRenderPool";
import { isAdvertisingRestricted } from "../../src/shared/segments/advertising";
import { buildCatalogCandidate } from "../../src/modules/posts/templates/_design/catalogPlan";
import { PHASE_A_DESIGN_FAMILY_IDS } from "../../src/modules/posts/templates/_design/families";
import { buildDesignSpecFromDesign } from "../../src/modules/posts/templates/_design/renderDesign";
import type {
  DesignData,
  DesignFormat,
  DesignOverrides,
} from "../../src/modules/posts/templates/_design/spec";

const ROOT = process.cwd();
const OUT_FILE = path.join(ROOT, "tmp/design-qa/timing.json");
const FORMATS: DesignFormat[] = ["square", "portrait", "story"];
const PROFILES = ["full", "realistic"] as const;
type Profile = (typeof PROFILES)[number];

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

const REALISTIC_DATA: DesignData = {
  ...FULL_DATA,
  services: [
    { name: "Consulta inicial", price: 80, icon: "calendar-days" },
    { name: "Sessão personalizada", price: 120, icon: "sparkles" },
    { name: "Avaliação detalhada", price: null, icon: "heart-pulse" },
    { name: "Acompanhamento", price: 95, icon: "clock" },
  ],
};

const FULL_OVERRIDES: DesignOverrides = {
  qr: {
    data: "https://agendai.app/s/qa-design?source=automated-qa",
    enabled: true,
  },
};

type Sample = {
  designKey: string;
  family: string;
  cohort: "novo" | "legado";
  segment: string;
  format: DesignFormat;
  profile: Profile;
  buildMs: number;
  renderMs: number;
  attempts: number;
  bytes: number;
  error?: string;
};

/** Espelha `renderPostSpecWithRetry` do QA: retry só em POST_RENDER_TIMEOUT. */
async function renderWithRetry(
  spec: Parameters<typeof renderPostSpec>[0],
): Promise<{ ms: number; attempts: number; bytes: number; error?: string }> {
  const startedAt = process.hrtime.bigint();
  let attempts = 0;
  let lastError: unknown;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    attempts = attempt;
    try {
      const result = await renderPostSpec(spec);
      return {
        ms: Number(process.hrtime.bigint() - startedAt) / 1e6,
        attempts,
        bytes: result.bytes,
      };
    } catch (error) {
      lastError = error;
      const code =
        error && typeof error === "object" && "code" in error
          ? (error as { code?: unknown }).code
          : undefined;
      if (code !== "POST_RENDER_TIMEOUT" || attempt === 3) break;
      await new Promise<void>((resolve) => setTimeout(resolve, 250 * attempt));
    }
  }
  return {
    ms: Number(process.hrtime.bigint() - startedAt) / 1e6,
    attempts,
    bytes: 0,
    error:
      lastError instanceof Error ? lastError.message : String(lastError),
  };
}

function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return 0;
  const index = Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1);
  return sorted[Math.max(0, index)]!;
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

function stats(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    count: sorted.length,
    p50: round(quantile(sorted, 0.5)),
    p95: round(quantile(sorted, 0.95)),
    max: round(sorted[sorted.length - 1] ?? 0),
    mean: round(sorted.reduce((sum, value) => sum + value, 0) / (sorted.length || 1)),
  };
}

async function main(): Promise<void> {
  const designs = buildCatalogCandidate().map((design) => ({
    ...design,
    status: "draft" as const,
  }));
  const samples: Sample[] = [];
  const total = designs.length * FORMATS.length * PROFILES.length;
  let done = 0;
  const startedAt = Date.now();

  for (const design of designs) {
    const segment = design.segments[0]!;
    const restricted = isAdvertisingRestricted(segment);
    const cohort = PHASE_A_DESIGN_FAMILY_IDS.includes(design.layoutId)
      ? "novo"
      : "legado";

    for (const format of FORMATS) {
      for (const profile of PROFILES) {
        const data = profile === "full" ? FULL_DATA : REALISTIC_DATA;
        const overrides = profile === "full" ? FULL_OVERRIDES : {};
        const buildStartedAt = process.hrtime.bigint();
        const built = await buildDesignSpecFromDesign(design, {
          designKey: design.key,
          designVersion: design.version,
          segment,
          data,
          overrides,
          format,
          advertisingRestricted: restricted,
        });
        const buildMs = Number(process.hrtime.bigint() - buildStartedAt) / 1e6;
        const rendered = await renderWithRetry(built.spec);
        samples.push({
          designKey: design.key,
          family: design.layoutId,
          cohort,
          segment,
          format,
          profile,
          buildMs: round(buildMs),
          renderMs: round(rendered.ms),
          attempts: rendered.attempts,
          bytes: rendered.bytes,
          ...(rendered.error ? { error: rendered.error } : {}),
        });
        done += 1;
        if (done % 100 === 0 || done === total) {
          console.log(
            `timing ${done}/${total} (${Math.round((Date.now() - startedAt) / 1000)}s)`,
          );
        }
      }
    }
  }

  const byGroup: Record<string, ReturnType<typeof stats>> = {};
  for (const cohort of ["novo", "legado"] as const) {
    for (const format of FORMATS) {
      for (const profile of PROFILES) {
        const key = `${cohort}|${format}|${profile}`;
        byGroup[key] = stats(
          samples
            .filter(
              (sample) =>
                sample.cohort === cohort &&
                sample.format === format &&
                sample.profile === profile,
            )
            .map((sample) => sample.renderMs),
        );
      }
    }
    byGroup[`${cohort}|ALL`] = stats(
      samples.filter((sample) => sample.cohort === cohort).map((sample) => sample.renderMs),
    );
  }

  const failures = samples.filter((sample) => sample.error);
  const retried = samples.filter((sample) => sample.attempts > 1);
  const overTimeout = samples.filter((sample) => sample.renderMs > 15_000);

  const slowest = [...samples]
    .sort((left, right) => right.renderMs - left.renderMs)
    .slice(0, 10)
    .map((sample) => ({
      designKey: sample.designKey,
      cohort: sample.cohort,
      format: sample.format,
      profile: sample.profile,
      renderMs: sample.renderMs,
      attempts: sample.attempts,
      bytes: sample.bytes,
    }));

  const report = {
    generatedAt: new Date().toISOString(),
    serial: process.env.POST_RENDER_WORKERS,
    timeoutMs: Number(process.env.POST_RENDER_TIMEOUT_MS),
    node: process.version,
    platform: `${process.platform}:${process.arch}`,
    totalRenders: samples.length,
    durationMs: Date.now() - startedAt,
    statsByGroup: byGroup,
    overall: stats(samples.map((sample) => sample.renderMs)),
    buildOverall: stats(samples.map((sample) => sample.buildMs)),
    retries: {
      rendersWithRetry: retried.length,
      totalExtraAttempts: retried.reduce((sum, sample) => sum + sample.attempts - 1, 0),
      samples: retried.slice(0, 20),
    },
    failures,
    over15s: overTimeout.length,
    slowest10: slowest,
    samples,
  };

  mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  writeFileSync(OUT_FILE, `${JSON.stringify(report, null, 2)}\n`, "utf8");

  console.log("\n=== TEMPO DE RENDER (serial, timeout de produção 15 s) ===");
  for (const [key, value] of Object.entries(byGroup)) {
    console.log(
      `${key.padEnd(24)} n=${String(value.count).padStart(4)} p50=${String(value.p50).padStart(7)}ms p95=${String(value.p95).padStart(7)}ms max=${String(value.max).padStart(7)}ms`,
    );
  }
  console.log(
    `geral p50=${report.overall.p50}ms p95=${report.overall.p95}ms max=${report.overall.max}ms`,
  );
  console.log(
    `retries=${report.retries.rendersWithRetry} (tentativas extras ${report.retries.totalExtraAttempts}); >15s=${report.over15s}; falhas=${failures.length}`,
  );
  console.log("top 10:");
  for (const sample of slowest) {
    console.log(
      `  ${sample.cohort} ${sample.designKey} ${sample.format}/${sample.profile} ${sample.renderMs}ms bytes=${sample.bytes} attempts=${sample.attempts}`,
    );
  }
  console.log(`relatório: ${path.relative(ROOT, OUT_FILE)}`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closePostRenderPool();
  });
