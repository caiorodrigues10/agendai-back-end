/**
 * Atendimento manual no número do salão.
 *
 * A Evolution entrega com `fromMe` tanto o que o salão digita no celular quanto
 * o que a plataforma envia. Cada envio da plataforma é anotado antes de sair; um
 * `fromMe` sem anotação foi digitado por uma pessoa, e o atendente de IA fica
 * em silêncio com aquele cliente por algumas horas.
 */
import { createHash } from "node:crypto";
import { getApiRedisConnection, warmupApiRedis } from "@/shared/infra/queue/redisConnection";
import { getModuleLogger } from "@/shared/utils/logger";

const logger = getModuleLogger("whatsapp:human-pause");

const SENT_TTL_SECONDS = 10 * 60;
const SENT_PREFIX = "whatsapp:sent:";
const PAUSE_PREFIX = "whatsappai:humanpause:";
const memory = new Map<string, number>();
const streaks = new Map<string, number>();

function pauseSeconds(): number {
  const hours = Number(process.env.WHATSAPP_AI_HUMAN_PAUSE_HOURS);
  return (hours > 0 ? hours : 12) * 3600;
}

/** O WhatsApp às vezes entrega o celular brasileiro sem o nono dígito. */
const phoneKey = (phone: string) =>
  phone.replace(/\D/g, "").replace(/^(55\d{2})9(\d{8})$/, "$1$2");

const sentKey = (instance: string, phone: string, text: string) =>
  `${SENT_PREFIX}${instance}:${phoneKey(phone)}:${createHash("sha1").update(text.trim()).digest("hex")}`;

async function redis() {
  if (process.env.VITEST) return null;
  const client = getApiRedisConnection();
  if (client.status !== "ready") await warmupApiRedis(1_000);
  return client;
}

async function put(key: string, ttl: number): Promise<void> {
  const client = await redis();
  if (client) await client.set(key, "1", "EX", ttl);
  else memory.set(key, Date.now() + ttl * 1000);
}

async function has(key: string): Promise<boolean> {
  const client = await redis();
  if (client) return (await client.exists(key)) === 1;
  return (memory.get(key) ?? 0) > Date.now();
}

/** Chamar ANTES do envio: o eco pode chegar antes da resposta da Evolution. */
export async function recordPlatformSend(instance: string, phone: string, text: string) {
  if (!instance.startsWith("shop-")) return;
  await put(sentKey(instance, phone, text), SENT_TTL_SECONDS).catch((err) =>
    logger.warn({ err }, "Falha ao anotar envio da plataforma")
  );
}

export async function isAiPausedByHuman(barbershopId: string, phone: string): Promise<boolean> {
  return has(`${PAUSE_PREFIX}${barbershopId}:${phoneKey(phone)}`).catch(() => false);
}

/** O dono devolveu a conversa ao bot: encerra a pausa por resposta manual. */
export async function clearAiHumanPause(barbershopId: string, phone: string): Promise<void> {
  const key = `${PAUSE_PREFIX}${barbershopId}:${phoneKey(phone)}`;
  const client = await redis();
  if (client) await client.del(key);
  else memory.delete(key);
}

/** true só na primeira chamada de cada chave dentro do prazo. */
export async function claimOncePer(key: string, ttlSeconds: number): Promise<boolean> {
  const full = `whatsappai:once:${key}`;
  const client = await redis();
  if (client) return (await client.set(full, "1", "EX", ttlSeconds, "NX")) === "OK";
  if ((memory.get(full) ?? 0) > Date.now()) return false;
  memory.set(full, Date.now() + ttlSeconds * 1000);
  return true;
}

/** Conta ocorrências seguidas; `hit: false` zera a sequência. */
export async function countStreak(key: string, hit: boolean, ttlSeconds: number): Promise<number> {
  const full = `whatsappai:streak:${key}`;
  const client = await redis();
  if (client) {
    if (!hit) {
      await client.del(full);
      return 0;
    }
    const count = await client.incr(full);
    await client.expire(full, ttlSeconds);
    return count;
  }
  const count = hit ? (streaks.get(full) ?? 0) + 1 : 0;
  streaks.set(full, count);
  return count;
}

/** Texto que identifica a mensagem; null para reação, apagada etc. */
function outgoingContent(message: any): string | null {
  if (!message) return null;
  const inner =
    message.ephemeralMessage?.message ?? message.documentWithCaptionMessage?.message ?? message;
  const text = inner.conversation ?? inner.extendedTextMessage?.text;
  if (typeof text === "string") return text;
  const media = inner.imageMessage ?? inner.documentMessage ?? inner.videoMessage;
  if (media) return media.caption || media.fileName || "";
  return inner.audioMessage || inner.stickerMessage ? "" : null;
}

/** true = o corpo é uma mensagem `fromMe` do número de um salão (nada a enfileirar). */
export async function handleShopOutgoing(body: unknown): Promise<boolean> {
  const root = body as any;
  const data = root?.data ?? root;
  if (data?.key?.fromMe !== true && data?.fromMe !== true) return false;

  const instance = String(root?.instance ?? root?.instanceName ?? "");
  if (!instance.startsWith("shop-")) return false;

  const jid = String(data.key?.remoteJid ?? "");
  const target = jid.endsWith("@lid") ? String(data.key?.remoteJidAlt ?? data.key?.senderPn ?? jid) : jid;
  if (target.endsWith("@g.us") || target.endsWith("@broadcast")) return true;

  const phone = target.split("@")[0].split(":")[0];
  const self = String(root?.sender ?? "").split("@")[0].split(":")[0];
  const content = outgoingContent(data.message);
  if (!phone || content === null || phoneKey(phone) === phoneKey(self)) return true;

  try {
    if (await has(sentKey(instance, phone, content))) return true;
    const barbershopId = instance.slice("shop-".length);
    await put(`${PAUSE_PREFIX}${barbershopId}:${phoneKey(phone)}`, pauseSeconds());
  } catch (err) {
    // Sem Redis não dá para saber quem enviou: melhor não pausar.
    logger.warn({ err }, "Falha ao registrar atendimento manual");
  }
  return true;
}
