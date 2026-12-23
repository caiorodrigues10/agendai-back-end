import { destravarWorker } from "@/shared/infra/queue/destravarWorker";
import { botBackoff } from "./botRetry";
/**
 * Worker BullMQ do assistente de WhatsApp.
 *
 * Lazy com auto-stop — sobe quando há jobs e para após 60s ocioso, igual ao
 * worker de WhatsApp.
 */
import { Worker, Job } from "bullmq";
import { getRedisConnection } from "./redisConnection";
import { OwnerBotJobData } from "./ownerBotQueue";
import { getModuleLogger } from "@/shared/utils/logger";
import { jobCorrelationId } from "@/shared/utils/correlationContext";
import { runWorkerJob } from "./workerConcurrency";
import { OwnerBotService } from "@/modules/whatsappOwnerBot/ownerBotService";
import { shouldRunWorkers, getBotWorkerConcurrency } from "@/shared/config/processRole";
import { withPhoneLock } from "./phoneLock";
import { markInboundDone } from "./inboundMessages";

const logger = getModuleLogger("queue:owner-bot");

const QUEUE_NAME = "owner-bot";
const IDLE_TIMEOUT_MS = 60_000;

let _worker: Worker<OwnerBotJobData> | null = null;
let _idleTimer: ReturnType<typeof setTimeout> | null = null;
/** Iniciado via start* (processo dedicado/all): nunca para por idle. */
let _persistent = false;
/** Singleton: um store fallback só vale se sobreviver entre mensagens. */
let _service: OwnerBotService | null = null;

function resetIdleTimer(): void {
  if (_persistent) return;
  if (_idleTimer) clearTimeout(_idleTimer);
  _idleTimer = setTimeout(() => {
    void stopOwnerBotWorker();
  }, IDLE_TIMEOUT_MS);
}

function createWorker(): Worker<OwnerBotJobData> {
  const worker = new Worker<OwnerBotJobData>(
    QUEUE_NAME,
    (job: Job<OwnerBotJobData>) =>
      runWorkerJob(
        jobCorrelationId(QUEUE_NAME, job.id, job.data.correlationId),
        async () => {
          if (_idleTimer) clearTimeout(_idleTimer);
          if (!_service) _service = new OwnerBotService();
          const service = _service;
          await withPhoneLock(`ownerbot:${job.data.phone}`, () =>
            (logger.info({ jobId: job.id }, "DIAG conversa reservada"), service.handleIncoming)
            .call(service, {
              messageId: job.data.messageId,
              phone: job.data.phone,
              text: job.data.text,
              ...(job.data.mentionedPhone
                ? { mentionedPhone: job.data.mentionedPhone }
                : {}),
              instanceName: job.data.instanceName,
              ...(job.data.remoteJid ? { remoteJid: job.data.remoteJid } : {}),
              ...(job.data.media ? { media: job.data.media } : {}),
            })
          );
          resetIdleTimer();
          return { handled: true };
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
  worker.on("active", (job) => {
    logger.info({ jobId: job.id }, "Job do assistente iniciado");
  });

  worker.on("completed", (job) => {
    void markInboundDone(job?.id);
    const durationMs =
      job && job.finishedOn && job.processedOn ? job.finishedOn - job.processedOn : null;
    logger.info(
      { jobId: job?.id, durationMs, attemptsMade: job?.attemptsMade },
      "Job do assistente concluído"
    );
  });

  worker.on("stalled", (jobId) => {
    logger.warn({ jobId }, "Job do assistente travado (stalled) — será retentado");
  });

  worker.on("failed", (job, err) => {
    logger.error(
      { err, jobId: job?.id, correlationId: job?.data?.correlationId },
      "Job do assistente falhou"
    );
    resetIdleTimer();
  });

  worker.on("error", (err) => {
    logger.error({ err }, "Worker do assistente com erro");
  });

  worker.on("ready", () => resetIdleTimer());

  setTimeout(() => {
    const b = (worker as any).backend;
    logger.info({ comandos: b?.connection?.status, espera: b?.blockingConnection?.status, socket: b?.blockingConnection?._client?.status }, "DIAG conexao");
  }, 20_000).unref();

  return worker;
}

export const ownerBotWorker = new Proxy({} as Worker<OwnerBotJobData>, {
  get(_t, prop, receiver) {
    if (!_worker) _worker = createWorker();
    const value = Reflect.get(_worker, prop, receiver);
    return typeof value === "function" ? value.bind(_worker) : value;
  },
});

export async function ensureOwnerBotWorker(): Promise<void> {
  if (process.env.VITEST) return;
  if (!shouldRunWorkers()) return;
  if (!_worker) {
    _worker = createWorker();
    logger.info("Worker do assistente iniciado (on-demand)");
  }
  if (_idleTimer) clearTimeout(_idleTimer);
}

export async function startOwnerBotWorker(): Promise<void> {
  if (process.env.VITEST) return;
  _persistent = true;
  if (_idleTimer) {
    clearTimeout(_idleTimer);
    _idleTimer = null;
  }
  if (!_worker) _worker = createWorker();
  logger.info("Worker do assistente iniciado");
}

export async function stopOwnerBotWorker(): Promise<void> {
  if (_idleTimer) {
    clearTimeout(_idleTimer);
    _idleTimer = null;
  }
  if (_worker) {
    await _worker.close();
    _worker = null;
    logger.info("Worker do assistente parado (ocioso)");
  }
}
