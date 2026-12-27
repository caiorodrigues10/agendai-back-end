/**
 * Erros técnicos da divulgação para o painel (últimos 1000), no Redis.
 * Se o próprio Redis cair, ficam na memória deste processo.
 */
import { getRedisConnection } from "@/shared/infra/queue/redisConnection";
import { getModuleLogger } from "@/shared/utils/logger";
import { safeText } from "./outreachLog";

const logger = getModuleLogger("outreach:errors");
const KEY = "outreach:errors";
const KEEP = 1_000;

export type ErrorSource = "servidor" | "fila" | "banco" | "redis" | "webhook" | "evolution";
export interface SystemError { source: ErrorSource; message: string; at: string; count: number }

let memory: SystemError[] = [];

/** Repetição do mesmo erro só aumenta o contador, para não esconder os outros. */
const merge = (last: SystemError | undefined, entry: SystemError): SystemError | null =>
  last && last.source === entry.source && last.message === entry.message ? { ...entry, count: last.count + 1 } : null;

export function classify(err: unknown, fallback: ErrorSource): ErrorSource {
  const text = err instanceof Error ? `${err.name} ${err.message}` : String(err);
  if (/prisma/i.test(text)) return "banco";
  if (/redis|ECONNREFUSED.*6379/i.test(text)) return "redis";
  return fallback;
}

/** Nunca lança: registrar um erro não pode causar outro. */
export async function reportError(source: ErrorSource, error: unknown): Promise<void> {
  const raw = error instanceof Error ? error.message : String(error);
  const entry: SystemError = { source, message: safeText(raw), at: new Date().toISOString(), count: 1 };
  logger.warn({ source, reason: entry.message }, "Erro na divulgação");
  if (process.env.VITEST) return;
  try {
    const redis = getRedisConnection();
    const head = await redis.lindex(KEY, 0);
    const repeated = merge(head ? (JSON.parse(head) as SystemError) : undefined, entry);
    if (repeated) await redis.lset(KEY, 0, JSON.stringify(repeated));
    else {
      await redis.lpush(KEY, JSON.stringify(entry));
      await redis.ltrim(KEY, 0, KEEP - 1);
    }
  } catch {
    const repeated = merge(memory[0], entry);
    if (repeated) memory[0] = repeated;
    else memory = [entry, ...memory].slice(0, KEEP);
  }
}

export async function listErrors(limit = 50): Promise<SystemError[]> {
  try {
    const rows = await getRedisConnection().lrange(KEY, 0, limit - 1);
    return [...memory, ...rows.map((row) => JSON.parse(row) as SystemError)].slice(0, limit);
  } catch (err) {
    const message = safeText(err instanceof Error ? err.message : String(err));
    return [{ source: "redis", message: `Redis indisponível: ${message}`, at: new Date().toISOString(), count: 1 }, ...memory];
  }
}
