/**
 * Freio de memória do robô de contatos: ele roda no mesmo processo dos envios,
 * então pausa antes de o servidor ficar sem memória.
 */
import { totalmem } from "node:os";

const MB = 1024 * 1024;
const DEFAULT_LIMIT_MB = 400;

/** OUTREACH_FINDER_MAX_MB, ou 80% do limite do servidor, ou 400 MB. */
function limitMb(): number {
  const configured = Number(process.env.OUTREACH_FINDER_MAX_MB);
  if (configured > 0) return configured;
  const server = process.constrainedMemory?.() ?? 0;
  return server > 0 && server < totalmem() ? Math.floor((server * 0.8) / MB) : DEFAULT_LIMIT_MB;
}

/** Interrompe a leitura sem contar como falha. */
export class MemoryPause extends Error {}

/** Texto da pausa quando a memória passou do limite; `null` quando pode seguir. */
export function memoryPause(): string | null {
  const used = Math.round(process.memoryUsage().rss / MB);
  const limit = limitMb();
  return used > limit ? `Robô pausado por memória (${used} MB em uso, limite ${limit} MB). Tenta de novo sozinho.` : null;
}
