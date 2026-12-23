import { botJobOptions } from "./botRetry";
/**
 * Fila BullMQ das mensagens recebidas pelo assistente de WhatsApp.
 *
 * A entrada é assíncrona de propósito: o webhook responde 200 na hora e o
 * processamento acontece no worker, com retry e limite por número.
 */
import { Queue, QueueEvents } from "bullmq";
import { getApiRedisConnection, getRedisConnection } from "./redisConnection";
import { toBullJobId } from "./jobId";
import { saveInbound } from "./inboundMessages";
import { getModuleLogger } from "@/shared/utils/logger";
import { getCorrelationId } from "@/shared/utils/correlationContext";

export interface OwnerBotJobData {
  /** Quando a mensagem foi enviada; sem essa informação, quando chegou (ms). */
  receivedAt?: number;
  messageId: string;
  phone: string;
  text: string;
  /** Telefone citado pelo dono, separado do texto livre sanitizado. */
  mentionedPhone?: string;
  instanceName?: string;
  correlationId?: string;
  media?: { type: "image" | "document" | "audio" | "video"; mimetype?: string; fileName?: string; fileLength?: number };
  remoteJid?: string;
}

const QUEUE_NAME = "owner-bot";
const logger = getModuleLogger("queue:owner-bot");

let _queue: Queue<OwnerBotJobData> | null = null;
let _events: QueueEvents | null = null;

function getQueue(): Queue<OwnerBotJobData> {
  if (!_queue) {
    const connection = getApiRedisConnection();
    if (connection.status !== "ready") throw new Error("Redis da API ainda não está pronto");
    _queue = new Queue<OwnerBotJobData>(QUEUE_NAME, {
      connection,
      skipWaitingForReady: true,
      defaultJobOptions: botJobOptions,
    });
  }
  return _queue;
}

function getEvents(): QueueEvents {
  if (!_events) {
    _events = new QueueEvents(QUEUE_NAME, { connection: getRedisConnection() });
  }
  return _events;
}

export const ownerBotQueue = new Proxy({} as Queue<OwnerBotJobData>, {
  get(_t, prop, receiver) {
    const q = getQueue();
    const value = Reflect.get(q, prop, receiver);
    return typeof value === "function" ? value.bind(q) : value;
  },
});

export const ownerBotQueueEvents = new Proxy({} as QueueEvents, {
  get(_t, prop, receiver) {
    const e = getEvents();
    const value = Reflect.get(e, prop, receiver);
    return typeof value === "function" ? value.bind(e) : value;
  },
});

/**
 * Enfileira a mensagem. O jobId é o id da mensagem na Evolution — assim a
 * reentrega do webhook não vira um segundo processamento.
 */
export async function enqueueOwnerBotMessage(data: OwnerBotJobData): Promise<void> {
  if (process.env.VITEST) return;
  const jobId = toBullJobId(`ownerbot-${data.messageId}`);
  const job = { ...data, receivedAt: data.receivedAt ?? Date.now(), correlationId: data.correlationId ?? getCorrelationId() };
  // Antes da fila: se o Redis falhar, a mensagem fica guardada.
  await saveInbound("owner-bot", jobId!, job);
  await getQueue().add("handle", job, { jobId });
  logger.debug({ messageId: data.messageId }, "Mensagem do assistente enfileirada");
}
