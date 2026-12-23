import { destravarWorker } from "@/shared/infra/queue/destravarWorker";
import { botBackoff } from "./botRetry";
/**
 * Worker BullMQ do atendente de IA.
 *
 * Lazy com auto-stop — sobe quando há jobs e para após 60s ocioso, igual ao
 * worker do assistente do dono.
 */
import { Worker, Job } from "bullmq";
import { getRedisConnection } from "./redisConnection";
import { WhatsAppAiJobData } from "./whatsappAiQueue";
import { getModuleLogger } from "@/shared/utils/logger";
import { jobCorrelationId } from "@/shared/utils/correlationContext";
import { runWorkerJob } from "./workerConcurrency";
import { WhatsAppAiService } from "@/modules/whatsappAi/whatsappAiService";
import { shouldRunWorkers, getBotWorkerConcurrency } from "@/shared/config/processRole";
import { withPhoneLock } from "./phoneLock";
import { markInboundDone } from "./inboundMessages";

const logger = getModuleLogger("queue:whatsapp-ai");

const QUEUE_NAME = "whatsapp-ai";
const IDLE_TIMEOUT_MS = 60_000;

let _worker: Worker<WhatsAppAiJobData> | null = null;
let _idleTimer: ReturnType<typeof setTimeout> | null = null;
/** Iniciado via start* (processo dedicado/all): nunca para por idle. */
let _persistent = false;
/** Singleton: um store fallback só vale se sobreviver entre mensagens. */
let _service: WhatsAppAiService | null = null;

function resetIdleTimer(): void {
  if (_persistent) return;
  if (_idleTimer) clearTimeout(_idleTimer);
  _idleTimer = setTimeout(() => {
    void stopWhatsAppAiWorker();
  }, IDLE_TIMEOUT_MS);
}

function createWorker(): Worker<WhatsAppAiJobData> {
  const worker = new Worker<WhatsAppAiJobData>(
    QUEUE_NAME,
    (job: Job<WhatsAppAiJobData>) =>
      runWorkerJob(
        jobCorrelationId(QUEUE_NAME, job.id, job.data.correlationId),
        async () => {
          if (_idleTimer) clearTimeout(_idleTimer);
          if (!_service) _service = new WhatsAppAiService();
          const service = _service;
          const outcome = await withPhoneLock(`whatsappai:${job.data.phone}`, () =>
            service.handleIncoming({
              messageId: job.data.messageId,
              phone: job.data.phone,
              text: job.data.text,
              instanceName: job.data.instanceName,
              image: job.data.image,
              audio: job.data.audio,
            })
          );
          resetIdleTimer();
          return outcome;
        }
      ),
    {
      connection: getRedisConnection(),
      skipVersionCheck: true,
      concurrency: getBotWorkerConcurrency(),
      settings: { backoffStrategy: botBackoff },
      lockDuration: 120_000,
      limiter: { max: 10, duration: 1000 },
    }
  );

  destravarWorker(worker);
  worker.on("completed", (job) => {
    void markInboundDone(job?.id);
    const durationMs =
      job && job.finishedOn && job.processedOn ? job.finishedOn - job.processedOn : null;
    logger.info(
      { jobId: job?.id, durationMs, attemptsMade: job?.attemptsMade },
      "Job do atendente de IA concluído"
    );
  });

  worker.on("stalled", (jobId) => {
    logger.warn({ jobId }, "Job do atendente de IA travado (stalled) — será retentado");
  });

  worker.on("failed", (job, err) => {
    logger.error(
      { err, jobId: job?.id, correlationId: job?.data?.correlationId },
      "Job do atendente de IA falhou"
    );
    resetIdleTimer();
  });

  worker.on("error", (err) => {
    logger.error({ err }, "Worker do atendente de IA com erro");
  });

  worker.on("ready", () => resetIdleTimer());

  return worker;
}

export const whatsappAiWorker = new Proxy({} as Worker<WhatsAppAiJobData>, {
  get(_t, prop, receiver) {
    if (!_worker) _worker = createWorker();
    const value = Reflect.get(_worker, prop, receiver);
    return typeof value === "function" ? value.bind(_worker) : value;
  },
});

export async function ensureWhatsAppAiWorker(): Promise<void> {
  if (process.env.VITEST) return;
  if (!shouldRunWorkers()) return;
  if (!_worker) {
    _worker = createWorker();
    logger.info("Worker do atendente de IA iniciado (on-demand)");
  }
  if (_idleTimer) clearTimeout(_idleTimer);
}

export async function startWhatsAppAiWorker(): Promise<void> {
  if (process.env.VITEST) return;
  _persistent = true;
  if (_idleTimer) {
    clearTimeout(_idleTimer);
    _idleTimer = null;
  }
  if (!_worker) _worker = createWorker();
  logger.info("Worker do atendente de IA iniciado");
}

export async function stopWhatsAppAiWorker(): Promise<void> {
  if (_idleTimer) {
    clearTimeout(_idleTimer);
    _idleTimer = null;
  }
  if (_worker) {
    await _worker.close();
    _worker = null;
    logger.info("Worker do atendente de IA parado (ocioso)");
  }
}
