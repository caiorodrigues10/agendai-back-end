import { destravarWorker } from "@/shared/infra/queue/destravarWorker";
/**
 * Worker BullMQ para envio de WhatsApp.
 * Lazy com auto-stop — sobe quando há jobs, para após 60s ocioso.
 */
import { clientNoticeMark } from "@/modules/appointments/services/clientNotice";
import { reminderMark } from "@/modules/appointments/services/reminderSchedule";
import { Worker, Job } from "bullmq";
import { getRedisConnection } from "./redisConnection";
import { WhatsAppJobData } from "./whatsappQueue";
import { sendWhatsAppMessage } from "@/shared/services/evolutionApiService";
import { getModuleLogger } from "@/shared/utils/logger";
import { prisma } from "@/libs/prismaClient";
import { refreshCrmCampaignStatus } from "@/modules/crm/services/campaignStatusService";
import { jobCorrelationId } from "@/shared/utils/correlationContext";
import { runWorkerJob } from "./workerConcurrency";
import { shouldRunWorkers, getBotWorkerConcurrency } from "@/shared/config/processRole";

const logger = getModuleLogger('queue:whatsapp');

const QUEUE_NAME = "whatsapp";
const IDLE_TIMEOUT_MS = 60_000;

let _worker: Worker<WhatsAppJobData> | null = null;
let _idleTimer: ReturnType<typeof setTimeout> | null = null;
/** Iniciado via start* (processo dedicado/all): nunca para por idle. */
let _persistent = false;

function resetIdleTimer(): void {
  if (_persistent) return;
  if (_idleTimer) clearTimeout(_idleTimer);
  _idleTimer = setTimeout(() => {
    stopWhatsAppWorker();
  }, IDLE_TIMEOUT_MS);
}

function createWorker(): Worker<WhatsAppJobData> {
  const worker = new Worker<WhatsAppJobData>(
    QUEUE_NAME,
    (job: Job<WhatsAppJobData>) =>
      runWorkerJob(
        jobCorrelationId(QUEUE_NAME, job.id, job.data.correlationId),
        async () => {
          if (_idleTimer) clearTimeout(_idleTimer);

          const { phone, message, instanceName, platform, campaignRecipientId } = job.data;
          if (job.data.botReply) {
            const { getPlatformWhatsAppSettings } = await import("@/shared/services/platformWhatsAppSettings");
            const settings = await getPlatformWhatsAppSettings();
            const enabled = job.data.botReply === "ai" ? settings.aiGloballyEnabled : settings.ownerBotGloballyEnabled;
            if (!enabled || settings.outboundPaused) return { sent: false };
          }

          logger.debug({ jobId: job.id, attempt: job.attemptsMade + 1, maxAttempts: job.opts.attempts }, 'Processing WhatsApp job');

          const sent = await sendWhatsAppMessage(phone, message, {
            instanceName: instanceName || undefined,
            platform: Boolean(platform),
          });

          if (!sent) {
            throw new Error(`Falha ao enviar WhatsApp`);
          }
          // Lembrete confirmado pelo provedor: só aqui o agendamento é
          // marcado como lembrado (falha total + retries esgotados não marca).
          if (job.data.notificationType === "APPOINTMENT_REMINDER" && job.data.sourceId) {
            await prisma.appointment
              .updateMany(reminderMark(job.data.sourceId, job.data.deduplicationKey))
              .catch((err: unknown) =>
                logger.warn({ err, appointmentId: job.data.sourceId }, "Falha ao marcar lembrete enviado"),
              );
          }
          const noticeMark = job.data.sourceId
            ? clientNoticeMark(job.data.sourceId, job.data.deduplicationKey)
            : null;
          if (noticeMark) {
            await prisma.appointment
              .updateMany(noticeMark)
              .catch((err: unknown) =>
                logger.warn({ err, appointmentId: job.data.sourceId }, "Falha ao marcar aviso enviado"),
              );
          }
          if (campaignRecipientId) {
            const recipient = await prisma.crmCampaignRecipient.update({ where: { id: campaignRecipientId }, data: { status: "SENT", sentAt: new Date(), error: null }, select: { campaignId: true } });
            await refreshCrmCampaignStatus(recipient.campaignId);
          }

          resetIdleTimer();
          return { sent: true };
        },
      ),
    {
      connection: getRedisConnection(),
      skipVersionCheck: true,
      concurrency: getBotWorkerConcurrency(),
      lockDuration: 120_000,
      limiter: { max: 10, duration: 1000 },
    }
  );

  destravarWorker(worker);
  worker.on("completed", (job) => {
    const durationMs =
      job && job.finishedOn && job.processedOn ? job.finishedOn - job.processedOn : null;
    logger.info(
      { jobId: job?.id, durationMs, attemptsMade: job?.attemptsMade },
      "WhatsApp job completed",
    );
  });

  worker.on("stalled", (jobId) => {
    logger.warn({ jobId }, "WhatsApp job stalled — será retentado");
  });

  worker.on("failed", (job, err) => {
    logger.error(
      { err, jobId: job?.id, correlationId: job?.data?.correlationId },
      "WhatsApp job failed",
    );
    if (job?.data.campaignRecipientId) {
      prisma.crmCampaignRecipient.update({ where: { id: job.data.campaignRecipientId }, data: { status: "FAILED", error: err.message.slice(0, 2000) }, select: { campaignId: true } })
        .then((recipient: { campaignId: string }) => refreshCrmCampaignStatus(recipient.campaignId))
        .catch((updateErr: unknown) => logger.error({ err: updateErr }, "Falha ao registrar resultado da campanha"));
    }
    resetIdleTimer();
  });

  worker.on("error", (err) => {
    logger.error({ err }, 'WhatsApp worker error');
  });

  worker.on("ready", () => {
    resetIdleTimer();
  });

  return worker;
}

/** Proxy legado — evita Worker no import de unit tests. */
export const whatsappWorker = new Proxy({} as Worker<WhatsAppJobData>, {
  get(_t, prop, receiver) {
    if (!_worker) _worker = createWorker();
    const value = Reflect.get(_worker, prop, receiver);
    return typeof value === "function" ? value.bind(_worker) : value;
  },
});

/** Ensure worker is running — chamado pelo enqueue. */
export async function ensureWhatsAppWorker(): Promise<void> {
  if (process.env.VITEST) return;
  if (!shouldRunWorkers()) return;
  if (!_worker) {
    _worker = createWorker();
    logger.info('WhatsApp worker started (on-demand)');
  }
  if (_idleTimer) clearTimeout(_idleTimer);
}

export async function startWhatsAppWorker(): Promise<void> {
  if (process.env.VITEST) return;
  _persistent = true;
  if (_idleTimer) {
    clearTimeout(_idleTimer);
    _idleTimer = null;
  }
  if (!_worker) _worker = createWorker();
  logger.info('WhatsApp worker started');
}

export async function stopWhatsAppWorker(): Promise<void> {
  if (_idleTimer) {
    clearTimeout(_idleTimer);
    _idleTimer = null;
  }
  if (_worker) {
    await _worker.close();
    _worker = null;
    logger.info('WhatsApp worker stopped (idle)');
  }
}
