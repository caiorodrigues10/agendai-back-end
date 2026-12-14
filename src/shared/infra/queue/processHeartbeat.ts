import type { ProcessRole } from "@/shared/config/processRole";
import { getModuleLogger } from "@/shared/utils/logger";
import { getRedisConnection } from "./redisConnection";

const logger = getModuleLogger("operations:heartbeat");
/**
 * Intervalo do heartbeat (padrão 60s). Cada batida é 1 comando no Redis; em
 * plano gratuito do Upstash isso conta no limite mensal. Configurável por
 * HEARTBEAT_INTERVAL_MS (entre 5s e 5min).
 */
function resolveIntervalMs(): number {
  const parsed = Number(process.env.HEARTBEAT_INTERVAL_MS);
  if (Number.isInteger(parsed) && parsed >= 5_000 && parsed <= 300_000) return parsed;
  return 60_000;
}

const HEARTBEAT_INTERVAL_MS = resolveIntervalMs();
/** A chave expira depois de 3 batidas perdidas. */
const HEARTBEAT_TTL_SECONDS = Math.ceil((HEARTBEAT_INTERVAL_MS * 3) / 1000);
/** Acima disso o painel de operações considera o heartbeat "STALE" (2,5 batidas). */
export const HEARTBEAT_STALE_AFTER_MS = Math.round(HEARTBEAT_INTERVAL_MS * 2.5);
const timers = new Map<string, ReturnType<typeof setInterval>>();

export function processHeartbeatKey(role: "worker" | "scheduler"): string {
  return `agendai:operations:heartbeat:${role}`;
}

async function beat(role: "worker" | "scheduler"): Promise<void> {
  await getRedisConnection().set(
    processHeartbeatKey(role),
    new Date().toISOString(),
    "EX",
    HEARTBEAT_TTL_SECONDS,
  );
}

export async function startProcessHeartbeats(role: ProcessRole): Promise<void> {
  const roles: Array<"worker" | "scheduler"> =
    role === "all" ? ["worker", "scheduler"] : role === "worker" || role === "scheduler" ? [role] : [];
  for (const heartbeatRole of roles) {
    if (timers.has(heartbeatRole)) continue;
    await beat(heartbeatRole);
    const timer = setInterval(() => {
      beat(heartbeatRole).catch((error) =>
        logger.warn({ err: error, role: heartbeatRole }, "Falha ao publicar heartbeat"),
      );
    }, HEARTBEAT_INTERVAL_MS);
    timers.set(heartbeatRole, timer);
  }
}

export function stopProcessHeartbeats(): void {
  for (const timer of timers.values()) clearInterval(timer);
  timers.clear();
}