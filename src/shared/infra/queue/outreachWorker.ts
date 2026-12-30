import { destravarWorker } from "@/shared/infra/queue/destravarWorker";
/**
 * Worker BullMQ da divulgação. Fica sempre ligado (os jobs são atrasados de
 * propósito) e processa um envio por vez em cada número.
 */
import { beatOutreachWorker } from "@/modules/outreach/services/outreachSettings";
import { reconcileSendWindow, recordNextRun } from "@/modules/outreach/services/outreachQueueView";
import { recoverLostReplies } from "@/modules/outreach/services/inboundRecovery";
import { guardDeliveryRisk } from "@/modules/outreach/services/riskGuard";
import { robotRunsOutside } from "@/modules/outreach/services/externalRobot";
import { findContactsStep } from "@/modules/outreach/services/contactFinder";
import { importOvertureStep } from "@/modules/outreach/services/overtureImport";
import { importReceitaStep } from "@/modules/outreach/services/receitaImport";
import { autoResumeCampaigns } from "@/modules/outreach/services/autoResume";
import { topUpQueue } from "@/modules/outreach/services/topUpQueue";
import { releaseStuckSends } from "@/modules/outreach/services/stuckSends";
import { markAlive, reportDowntime } from "@/modules/outreach/services/uptime";
import { DelayedError, Job, Worker } from "bullmq";
import { getRedisConnection } from "./redisConnection";
import { OUTREACH_QUEUE_NAME, type OutreachJobData } from "./outreachContract";
import { container } from "tsyringe";
import { ProcessOutreachTickUseCase } from "@/modules/outreach/useCases/ProcessOutreachTickUseCase";
import type { OutreachTickResult } from "@/modules/outreach/dtos/IOutreachDTO";
import { getModuleLogger } from "@/shared/utils/logger";
import { classify, reportError } from "@/modules/outreach/services/errorLog";
import { jobCorrelationId, runWithCorrelationId } from "@/shared/utils/correlationContext";
import { shouldRunWorkers } from "@/shared/config/processRole";

const logger = getModuleLogger("queue:outreach");

let _importing = false;

async function runBaseImports(): Promise<void> {
  if (_importing || (await robotRunsOutside())) return;
  _importing = true;
  for (const step of [importReceitaStep, importOvertureStep]) {
    await step().catch((err: unknown) => reportError(classify(err, "fila"), err));
  }
  _importing = false;
}

let _worker: Worker<OutreachJobData> | null = null;
let _beat: NodeJS.Timeout | null = null;
let _recovery: NodeJS.Timeout | null = null;

/** Quantos números enviam ao mesmo tempo (OUTREACH_WORKER_CONCURRENCY, padrão 6). */
function outreachConcurrency(): number {
  const value = Number(process.env.OUTREACH_WORKER_CONCURRENCY || 6);
  return Number.isInteger(value) && value > 0 ? Math.min(value, 20) : 6;
}

function createWorker(): Worker<OutreachJobData> {
  const worker = new Worker<OutreachJobData>(
    OUTREACH_QUEUE_NAME,
    (job: Job<OutreachJobData>, token?: string) =>
      runWithCorrelationId(
        jobCorrelationId(OUTREACH_QUEUE_NAME, job.id, job.data.correlationId),
        async () => {
          let result: OutreachTickResult;
          try {
            result = await container.resolve(ProcessOutreachTickUseCase).execute(job.data.campaignId);
          } catch (err) {
            // Erro inesperado não pode matar o relógio da campanha: tenta de novo em 5 min.
            logger.error({ err, campaignId: job.data.campaignId }, "Erro no tick de divulgação");
            await reportError(classify(err, "fila"), err);
            result = { action: "reschedule", delayMs: 5 * 60_000, reason: "erro inesperado" };
          }

          logger.info({ result }, "Resultado do ciclo de divulgação");
          if (result.action === "reschedule") {
            // Mantém o MESMO job vivo: nenhum outro relógio pode ser criado
            // para a campanha enquanto ele existir.
            await recordNextRun(job.data.campaignId, result.delayMs, result.reason);
            await job.moveToDelayed(Date.now() + result.delayMs, token);
            throw new DelayedError();
          }

          return { done: true, reason: result.reason };
        }
      ),
    {
      connection: getRedisConnection(),
      skipVersionCheck: true,
      // Vagas próprias (fora das globais), para não atrasar lembretes; o tick garante um envio por vez em cada número.
      concurrency: outreachConcurrency(),
      lockDuration: 60_000,
    }
  );

  destravarWorker(worker);
  worker.on("failed", (job, err) => {
    logger.error({ err, jobId: job?.id }, "Outreach job failed");
    void reportError(classify(err, "fila"), err);
  });
  worker.on("error", (err) => {
    logger.error({ err }, "Outreach worker error");
    void reportError(classify(err, "fila"), err);
  });

  return worker;
}

export async function startOutreachWorker(): Promise<void> {
  if (process.env.VITEST) return;
  if (!_worker) {
    _worker = createWorker();
    const beat = () => {
      if (!_worker?.isRunning()) return;
      void beatOutreachWorker();
      void markAlive();
    };
    // Lê a última batida antes da primeira nova.
    await reportDowntime().catch(() => undefined);
    beat();
    _beat = setInterval(beat, 30_000);
    let busy = false;
    const maintain = async () => {
      if (busy) return;
      busy = true;
      // Um passo com falha não impede os outros.
      for (const step of [releaseStuckSends, recoverLostReplies, guardDeliveryRisk, autoResumeCampaigns, topUpQueue, async () => {
        if (!(await robotRunsOutside())) await findContactsStep();
      }, () => {
        // Demoram muitos minutos: rodam à parte, um por vez para poupar memória.
        void runBaseImports().catch((err: unknown) => reportError(classify(err, "fila"), err));
        return Promise.resolve();
      }]) {
        await step().catch((err: unknown) => reportError(classify(err, "fila"), err));
      }
      busy = false;
    };
    void maintain();
    _recovery = setInterval(() => void maintain(), 5 * 60_000);
    logger.info("Outreach worker started");
    void reconcileSendWindow().catch((err) => logger.warn({ err }, "Falha ao revisar janela de divulgação"));
  }
}

export async function ensureOutreachWorker(): Promise<void> {
  if (!shouldRunWorkers()) return;
  await startOutreachWorker();
}

export async function stopOutreachWorker(): Promise<void> {
  if (_beat) clearInterval(_beat);
  if (_recovery) clearInterval(_recovery);
  if (_worker) {
    await _worker.close();
    _worker = null;
    logger.info("Outreach worker stopped");
  }
}
