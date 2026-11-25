/**
 * Fase 0.1 — latência do motor atual (modelo price-split) para o plano do
 * gerador de posts por design.
 *
 * Mede, em processo NOVO (frio de verdade):
 *   1º render arte final 1080×1350 e 1º render de prévia 540;
 * depois 20 renders quentes de cada um, reportando p50/p95.
 * Prévia é medida em 2 modos: chave repetida (cache LRU do motor) e chave
 * única (render real, como no editor com overrides mudando).
 *
 * Rodar: npx tsx scripts/bench-phase0-design.ts
 */
import { renderPostLayers } from "../src/modules/posts/templates/_engine/render";
import { DOURADO_TOKENS } from "../src/modules/posts/templates/_engine/tokens";
import { priceSplitLayers } from "../src/modules/posts/templates/price-split/template";
import { SAMPLE_WORST } from "../src/modules/posts/templates/price-split/sample";
import type { RenderSpec } from "../src/modules/posts/templates/_engine/types";

const W = 1080;
const H = 1350;
const N = 20;

function pct(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function report(label: string, values: number[]): void {
  const ms = values.map((v) => Math.round(v));
  console.log(
    `${label}: p50=${Math.round(pct(values, 50))}ms p95=${Math.round(pct(values, 95))}ms ` +
      `min=${Math.min(...ms)}ms max=${Math.max(...ms)}ms  [${ms.join(", ")}]`
  );
}

function buildSpec(preview: boolean, salt = 0): RenderSpec {
  const data = salt
    // Prefixo garante mudança DENTRO do corte de 40 chars do sanitize → chave única.
    ? { ...SAMPLE_WORST, title: `${salt} ${SAMPLE_WORST.title}` }
    : SAMPLE_WORST;
  return {
    width: W,
    height: H,
    bg: DOURADO_TOKENS.panel,
    layers: priceSplitLayers(data, DOURADO_TOKENS, "feed-4x5"),
    ...(preview ? { preview: true as const } : {}),
  };
}

async function main(): Promise<void> {
  // ── Frio: 1º render de arte final (paga parse de fontes do satori) ──
  const coldFullStart = performance.now();
  const coldFull = await renderPostLayers(buildSpec(false));
  const coldFullMs = performance.now() - coldFullStart;
  console.log(
    `FRIO arte final 1080x1350: ${Math.round(coldFullMs)}ms ` +
      `(vector=${Math.round(coldFull.timings.vectorMs)} photo=${Math.round(coldFull.timings.photoMs)} compose=${Math.round(coldFull.timings.composeMs)}) ` +
      `${coldFull.mimeType} ${coldFull.bytes}B`
  );

  // ── Frio da prévia (1ª vez que o caminho preview roda neste processo) ──
  const coldPrevStart = performance.now();
  const coldPrev = await renderPostLayers(buildSpec(true));
  const coldPrevMs = performance.now() - coldPrevStart;
  console.log(
    `FRIO prévia 540: ${Math.round(coldPrevMs)}ms ${coldPrev.mimeType} ${coldPrev.bytes}B`
  );

  // ── Quente: 20 arte finals (chave nunca cacheia — só preview tem LRU) ──
  const fullTimes: number[] = [];
  for (let i = 0; i < N; i++) {
    const t0 = performance.now();
    await renderPostLayers(buildSpec(false));
    fullTimes.push(performance.now() - t0);
  }
  report(`QUENTE arte final 1080x1350 (n=${N})`, fullTimes);

  // ── Quente prévia, chave REPETIDA (cache LRU de preview) ──
  const previewCachedTimes: number[] = [];
  for (let i = 0; i < N; i++) {
    const t0 = performance.now();
    await renderPostLayers(buildSpec(true));
    previewCachedTimes.push(performance.now() - t0);
  }
  report(`QUENTE prévia 540 chave repetida (cache LRU, n=${N})`, previewCachedTimes);

  // ── Quente prévia, chave ÚNICA (render real, editor mudando override) ──
  const previewMissTimes: number[] = [];
  for (let i = 0; i < N; i++) {
    const t0 = performance.now();
    await renderPostLayers(buildSpec(true, i + 1));
    previewMissTimes.push(performance.now() - t0);
  }
  report(`QUENTE prévia 540 chave única (n=${N})`, previewMissTimes);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
