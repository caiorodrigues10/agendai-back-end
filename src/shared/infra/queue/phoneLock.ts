import { RedisDistributedLock } from "@/shared/infra/redis/distributedLock";
import { getApiRedisConnection } from "./redisConnection";
import { getModuleLogger } from "@/shared/utils/logger";

const logger = getModuleLogger("queue:phone-lock");

const LOCK_TTL_MS = 120_000;

/**
 * Serializa o processamento por conversa (telefone) entre processos:
 * duas mensagens do mesmo dono/cliente nunca são tratadas ao mesmo tempo,
 * então confirmações concorrentes não executam duas vezes.
 *
 * Sem o lock adquirido, lança erro para o BullMQ reagendar com backoff.
 * Se o Redis estiver indisponível, segue sem lock (o dedupe por mensagem
 * continua valendo) em vez de travar o atendimento.
 */
export async function withPhoneLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  let ownerId: string | null = null;
  let lock: RedisDistributedLock | null = null;
  try {
    lock = new RedisDistributedLock(getApiRedisConnection());
    ownerId = await lock.acquire(key, LOCK_TTL_MS);
  } catch (err) {
    logger.warn({ err, key }, "Lock por conversa indisponível — processando sem lock");
    return fn();
  }
  if (!ownerId) {
    throw new Error("Conversa ocupada — nova tentativa agendada");
  }
  try {
    return await fn();
  } finally {
    await lock.release(key, ownerId).catch(() => undefined);
  }
}
