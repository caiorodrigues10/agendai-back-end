import { botJobOptions } from "./botRetry";
/**
 * Fila BullMQ das mensagens recebidas pelo atendente de IA.
 *
 * Mesma ideia do assistente do dono: o webhook responde 200 na hora e o
 * processamento (resolver salão, montar a resposta, enviar) acontece no
 * worker, com retry.
 */
import { Queue, QueueEvents } from "bullmq";
import { getApiRedisConnection, getRedisConnection } from "./redisConnection";
import { toBullJobId } from "./jobId";
import { saveInbound } from "./inboundMessages";
import { getModuleLogger } from "@/shared/utils/logger";
import { getCorrelationId } from "@/shared/utils/correlationContext";

export interface WhatsAppAiJobData {
  messageId: string;
  phone: string;
  text: string;
  instanceName?: string;
  image?: { remoteJid?: string };
  audio?: boolean;
  correlationId?: string;
}

const QUEUE_NAME = "whatsapp-ai";
const logger = getModuleLogger("queue:whatsapp-ai");

let _queue: Queue<WhatsAppAiJobData> | null = null;
let _events: QueueEvents | null = null;

function getQueue(): Queue<WhatsAppAiJobData> {
  if (!_queue) {
    const connection = getApiRedisConnection();
    if (connection.status !== "ready") throw new Error("Redis da API ainda não está pronto");
    _queue = new Queue<WhatsAppAiJobData>(QUEUE_NAME, {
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

export const whatsappAiQueue = new Proxy({} as Queue<WhatsAppAiJobData>, {
  get(_t, prop, receiver) {
    const q = getQueue();
    const value = Reflect.get(q, prop, receiver);
    return typeof value === "function" ? value.bind(q) : value;
  },
});

export const whatsappAiQueueEvents = new Proxy({} as QueueEvents, {
  get(_t, prop, receiver) {
    const e = getEvents();
    const value = Reflect.get(e, prop, receiver);
    return typeof value === "function" ? value.bind(e) : value;
  },
});

/**
 * Enfileira a mensagem. O jobId vem do id da mensagem na Evolution — assim a
 * reentrega do webhook não vira um segundo processamento.
 */
export async function enqueueWhatsAppAiMessage(data: WhatsAppAiJobData): Promise<void> {
  if (process.env.VITEST) return;
  const jobId = toBullJobId(`whatsappai-${data.messageId}`);
  const job = { ...data, correlationId: data.correlationId ?? getCorrelationId() };
  // Antes da fila: se o Redis falhar, a mensagem fica guardada.
  await saveInbound("whatsapp-ai", jobId!, job);
  await getQueue().add("handle", job, { jobId });
  logger.debug({ messageId: data.messageId }, "Mensagem do atendente de IA enfileirada");
}
