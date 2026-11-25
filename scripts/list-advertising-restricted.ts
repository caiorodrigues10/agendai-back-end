/**
 * Fase 0.2 — lista `advertisingRestricted` por segmento em SEGMENT_CONFIGS.
 * Rodar: npx tsx scripts/list-advertising-restricted.ts
 */
import { SEGMENT_CONFIGS } from "../src/shared/segments";

const entries = Object.entries(SEGMENT_CONFIGS);
const restricted = entries.filter(([, cfg]) => cfg.advertisingRestricted === true);

console.log(`Total de segmentos: ${entries.length}`);
console.log(`advertisingRestricted = true (${restricted.length}):`);
for (const [seg, cfg] of restricted) console.log(`  - ${seg} (${cfg.label ?? ""})`);
console.log(`\nadvertisingRestricted ausente/false (${entries.length - restricted.length}):`);
console.log(`  ${entries.filter(([, c]) => c.advertisingRestricted !== true).map(([s]) => s).join(", ")}`);
