/** Quando o processo de envios volta, registra no painel quanto tempo ficou parado. */
import { getRedisConnection } from "@/shared/infra/queue/redisConnection";
import { reportError } from "./errorLog";

const KEY = "outreach:last-alive";
/** Abaixo disso é uma reinicialização normal de deploy. */
const GAP_MS = 3 * 60_000;

const when = (ms: number) => new Date(ms).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" });

export async function reportDowntime(now = Date.now()): Promise<void> {
  const last = Number(await getRedisConnection().get(KEY).catch(() => null));
  if (last && now - last > GAP_MS) {
    await reportError("servidor", `Envios parados de ${when(last)} até ${when(now)} (servidor fora do ar ou reiniciando)`);
  }
}

export async function markAlive(now = Date.now()): Promise<void> {
  await getRedisConnection().set(KEY, String(now)).catch(() => undefined);
}
