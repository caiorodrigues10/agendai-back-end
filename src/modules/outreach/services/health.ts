/** Avisos que precisam de ação, por número. Somem quando o problema passa. */
import { getRedisConnection } from "@/shared/infra/queue/redisConnection";
import { listOwnNumbers } from "./outreachNumbers";

export type HealthKind = "recovery" | "risk";
export interface HealthAlert { channel: string; kind: HealthKind; message: string }

const key = (kind: HealthKind, channel?: string) => `outreach:health:${kind}:${channel || "main"}`;

/** true = o aviso é novo (vale registrar no painel de erros). */
export async function setHealth(kind: HealthKind, channel: string | undefined, message: string | null): Promise<boolean> {
  const redis = getRedisConnection();
  if (!message) {
    await redis.del(key(kind, channel));
    return false;
  }
  const previous = await redis.get(key(kind, channel));
  await redis.set(key(kind, channel), message, "EX", 86_400);
  return previous !== message;
}

export async function listHealth(): Promise<HealthAlert[]> {
  const redis = getRedisConnection();
  const alerts: HealthAlert[] = [];
  for (const channel of ["", ...(await listOwnNumbers())]) {
    for (const kind of ["risk", "recovery"] as const) {
      const message = await redis.get(key(kind, channel));
      if (message) alerts.push({ channel, kind, message });
    }
  }
  return alerts;
}
