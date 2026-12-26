import "reflect-metadata";
import "tsconfig-paths/register";
import { shutdownTracing } from "@/shared/utils/telemetryBootstrap";
import { env } from "@/config/env";
import "@/shared/container";
import authConfig from "@/config/auth";
import { assertWebhookConfig } from "@/config/webhooks";
import { assertDbRole } from "@/shared/infra/database/assertDbRole";
import type { FastifyInstance } from "fastify";
import { getTasks as listCronTasks } from "node-cron";
import { prisma } from "@/libs/prismaClient";
import { realtimeHub } from "@/shared/services/realtimeService";
import { closeRedisConnections } from "@/shared/infra/queue/redisConnection";
import { stopPostBroadcastWorker } from "@/shared/infra/queue/postBroadcastWorker";
import { closePostRenderPool } from "@/shared/infra/worker/postRenderPool";
import { scheduleWhatsAppConnectionMonitor } from "@/shared/infra/cron/whatsappConnection.cron";
import { scheduleAppointmentReminders } from "@/shared/infra/cron/appointmentReminders.cron";
import { scheduleProductReservationDeadlines } from "@/shared/infra/cron/productReservations.cron";
import { schedulePostPublisher } from "@/shared/infra/cron/postPublisher.cron";
import { scheduleEmailReminders } from "@/shared/infra/cron/emailReminders.cron";
import { scheduleTrialCardCharges } from "@/shared/infra/cron/trialCardCharges.cron";
import { scheduleCleanOldLogs } from "@/shared/infra/cron/cleanOldLogs.cron";
import { scheduleSessionsCleanup } from "@/shared/infra/cron/sessionsCleanup.cron";
import { scheduleDailyWeatherLog } from "@/shared/infra/cron/dailyWeatherLog.cron";
import { scheduleCleanupExpiredPix } from "@/shared/infra/cron/cleanupExpiredPix.cron";
import { scheduleRefundReconciliation } from "@/shared/infra/cron/refundReconciliation.cron";
import {startFiscalWorker,stopFiscalWorker} from "@/modules/invoices/fiscalWorker";
import { scheduleInvoiceSync } from "@/shared/infra/cron/invoiceSync.cron";
import { scheduleDepositExpiration } from "@/modules/deposits/jobs/depositExpirationJob";
import { scheduleWaitlistExpiration } from "@/modules/waitlist/jobs/waitlistExpirationJob";
import { scheduleLateAppointmentsAlert } from "@/shared/infra/cron/lateAppointmentsAlert.cron";
import { scheduleOwnerBotPush } from "@/shared/infra/cron/ownerBotPush.cron";
import { scheduleDeadlineAlerts } from "@/shared/infra/cron/deadlineAlerts.cron";
import { scheduleDataImportCleanup } from "@/shared/infra/cron/dataImportCleanup.cron";
import { scheduleDataExportCleanup } from "@/shared/infra/cron/dataExportCleanup.cron";
import { scheduleTrafficConsolidation } from "@/modules/traffic/infra/trafficConsolidation.cron";
import { scheduleReferenceImagesCleanup } from "@/shared/infra/cron/referenceImagesCleanup.cron";
import {
  startWhatsAppWorker,
  startEmailWorker,
  stopWhatsAppWorker,
  stopEmailWorker,
  startNotificationDispatcher,
  startNotificationWorker,
  stopNotificationDispatcher,
  stopNotificationWorker,
  closeNotificationQueue,
  startOwnerBotWorker,
  stopOwnerBotWorker,
  startWhatsAppAiWorker,
  stopWhatsAppAiWorker,
  startOutreachWorker,
  stopOutreachWorker,
  startDataImportWorker,
  stopDataImportWorker,
  startDataExportWorker,
  stopDataExportWorker,
  startPostBroadcastWorker,
} from "@/shared/infra/queue/workers";
import { startInboundRecovery } from "@/shared/infra/queue/inboundSweeper";
import { cleanupTimers as cleanupBruteForceTimers } from "@/shared/services/bruteForceProtection";
import { initSentry } from "@/shared/utils/sentry";
import { getModuleLogger, withCorrelationLogs } from "@/shared/utils/logger";
import { shouldRunCrons, shouldRunWorkers, shouldRunApi } from "@/shared/config/processRole";
import { startProcessHeartbeats, stopProcessHeartbeats } from "@/shared/infra/queue/processHeartbeat";

initSentry();

// Trigger auth config validation (throws on startup if secrets not set)
void authConfig;

// Recusa subir em produção com ALLOW_INSECURE_WEBHOOKS=true ou com os
// segredos de webhook dos provedores habilitados ausentes/curtos (S4).
assertWebhookConfig();

const port = env.port;
const serverLogger = getModuleLogger('server');

/** Folga além da drenagem antes de forçar a saída — abaixo do stop_grace_period (30s). */
const FORCE_EXIT_EXTRA_MS = 4_000;

const WORKER_STOPS: Array<[string, () => Promise<void>]> = [
  ['fiscal worker',stopFiscalWorker],
  ['email worker', stopEmailWorker],
  ['whatsapp worker', stopWhatsAppWorker],
  ['notification worker', stopNotificationWorker],
  ['owner bot worker', stopOwnerBotWorker],
  ['whatsapp ai worker', stopWhatsAppAiWorker],
  ['outreach worker', stopOutreachWorker],
  ['post-broadcast worker', stopPostBroadcastWorker],
  ['data-import worker', stopDataImportWorker],
  ['data-export worker', stopDataExportWorker],
];

let shuttingDown = false;

/**
 * Storage warm-up: tenta um probe leve no GCS para detectar se está
 * funcional ou indisponível (billing desativado, sem credenciais, etc.)
 * e loga UMA mensagem clara sobre qual provedor está efetivamente ativo.
 */
async function probeStorageProviders(log: typeof serverLogger): Promise<void> {
  try {
    const { GcsStorageProvider } = await import(
      "@/shared/container/providers/StorageProvider/implementations/GcsStorageProvider"
    )
    // Verifica se GCS tem credenciais configuradas (sem fazer chamada de rede)
    const hasGcsConfig = Boolean(
      process.env.GCS_KEY_FILE_PATH ||
      process.env.GCS_CREDENTIALS_JSON ||
      process.env.GOOGLE_APPLICATION_CREDENTIALS
    )

    if (!hasGcsConfig) {
      log.warn(
        "[Storage] GCS sem credenciais configuradas — Cloudinary é o provedor efetivo de uploads."
      )
      return
    }

    // Credenciais existem — tenta um probe real (list objects no bucket com maxResults=1)
    const gcs = new GcsStorageProvider()
    try {
      // Força lazy init do storage + bucket
      const bucket = (gcs as any).bucket
      await bucket.getFiles({ maxResults: 1 })
      log.info(
        "[Storage] GCS conectado com sucesso — provedor primário de uploads."
      )
    } catch (probeErr: any) {
      const msg = probeErr?.errors?.[0]?.message ?? probeErr?.message ?? String(probeErr)
      log.warn(
        { err: probeErr },
        `[Storage] GCS indisponível (${msg}) — operando com Cloudinary como provedor primário de fato. ` +
        `Se reativar o billing do GCP, o sistema voltará a usar GCS automaticamente.`
      )
    }
  } catch {
    // Import falhou — ignora silenciosamente
  }
}

async function runStep(step: string, action: () => unknown | Promise<unknown>): Promise<void> {
  try {
    await action();
  } catch (err) {
    serverLogger.error({ err, step }, 'Shutdown: etapa falhou');
  }
}

function stopCrons(): void {
  for (const task of listCronTasks().values()) {
    void Promise.resolve(task.stop()).catch((err) =>
      serverLogger.error({ err }, 'Shutdown: falha ao parar cron'),
    );
  }
}

async function drainWorkers(deadlineMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, deadlineMs);
    timer.unref?.();
  });

  await Promise.race([
    Promise.all(
      WORKER_STOPS.map(async ([worker, stop]) => {
        try {
          await stop();
        } catch (err) {
          serverLogger.error({ err, worker }, 'Shutdown: falha ao parar worker');
        }
      }),
    ),
    deadline,
  ]);
  if (timer) clearTimeout(timer);
}

/**
 * Sequência de shutdown:
 * 1. parar de aceitar novos trabalhos (timers/heartbeats);
 * 2. suspender scheduler (crons) e dispatcher;
 * 3. drenar requests e jobs dentro de SHUTDOWN_DRAIN_TIMEOUT_MS
 *    (Fastify e BullMQ fundem "parar de aceitar" e "drenar" em close());
 * 4. liberar conexões de banco, Redis e realtime, e encerrar o pool de
 *    render de posts (worker threads);
 * 5. encerrar instrumentação.
 * Cada etapa tem try/catch próprio — a falha de uma não impede as demais.
 */
async function shutdown(app?: FastifyInstance): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  serverLogger.info("Shutting down...");

  const drainMs = env.shutdownDrainTimeoutMs;
  const forceTimer = setTimeout(() => {
    serverLogger.error({ drainMs }, 'Shutdown excedeu o prazo máximo — encerrando processo');
    process.exit(1);
  }, drainMs + FORCE_EXIT_EXTRA_MS);
  forceTimer.unref?.();

  await runStep('parar heartbeats', stopProcessHeartbeats);
  await runStep('parar timers de brute-force', cleanupBruteForceTimers);

  await runStep('parar crons', stopCrons);
  await runStep('parar dispatcher de notificações', stopNotificationDispatcher);

  if (app) {
    await runStep('drenar servidor HTTP', () => app.close());
  }
  await runStep('drenar workers', () => drainWorkers(drainMs));
  await runStep('fechar pool de render de posts', closePostRenderPool);

  await runStep('fechar fila de notificações', closeNotificationQueue);
  await runStep('fechar realtime', () => realtimeHub.stop());
  await runStep('fechar conexões Redis', closeRedisConnections);
  await runStep('desconectar Prisma', () => prisma.$disconnect());

  await runStep('encerrar tracing', shutdownTracing);

  clearTimeout(forceTimer);
  process.exit(0);
}

let currentApp: FastifyInstance | null = null;

async function start() {
  const role = env.processRole;
  // Sinais desde o início: SIGTERM durante o boot também drena (em vez de
  // morrer no meio da subida de workers).
  const onSignal = () => {
    if (shuttingDown) {
      serverLogger.warn('Sinal recebido durante o shutdown — forçando saída');
      process.exit(0);
    }
    void shutdown(currentApp ?? undefined);
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  serverLogger.info({ role }, 'Starting with process role');
  warnMissingWhatsAppAiConfig(serverLogger);
  await assertDbRole(prisma, serverLogger);

  if (shouldRunWorkers(role)) {
    // Sem isto, o que o robô muda no processo worker não chega à tela aberta.
    await realtimeHub.start();
    startFiscalWorker();
    await startEmailWorker();
    await startWhatsAppWorker();
    await startNotificationWorker();
    await startNotificationDispatcher();
    await startOwnerBotWorker();
    await startWhatsAppAiWorker();
    startInboundRecovery();
    await startOutreachWorker();
    await startDataImportWorker();
    await startDataExportWorker();
    await startPostBroadcastWorker();
    await startProcessHeartbeats("worker");
  }

  if (!shouldRunApi(role)) {
    serverLogger.info('Skipping API server (not api/all role)');
    if (shouldRunCrons(role)) {
      registerCrons(serverLogger);
      await startProcessHeartbeats("scheduler");
    }
    return;
  }

    const { buildApp } = await import("./app");
    const app = await buildApp();
    currentApp = app;
    try {
      // O warm-up da conexão Redis `api` roda no hook onReady do buildApp
      // (caminho comum entre o servidor real e os smoke tests com inject).
      await app.listen({ port, host: "0.0.0.0" });
      serverLogger.info({ port }, 'Server started');

    // Storage warm-up: loga UMA vez qual provedor está efetivamente ativo
    probeStorageProviders(serverLogger);

    if (shouldRunCrons(role)) {
      registerCrons(withCorrelationLogs(app.log));
      await startProcessHeartbeats("scheduler");
    }
  } catch (err) {
    serverLogger.error({ err }, 'Failed to start server');
    process.exit(1);
  }
}

/**
 * O atendente de IA no WhatsApp só funciona com a instância própria da IA e o
 * segredo do webhook configurados. Sem isso o webhook de IA responde 503 e as
 * mensagens do cliente final nunca chegam ao atendente.
 */
function warnMissingWhatsAppAiConfig(log: { warn: (obj: unknown, msg?: string) => void }): void {
  const missing: string[] = [];
  if (!process.env.EVOLUTION_AI_INSTANCE_NAME?.trim()) missing.push('EVOLUTION_AI_INSTANCE_NAME');
  if (!process.env.EVOLUTION_WEBHOOK_SECRET?.trim()) missing.push('EVOLUTION_WEBHOOK_SECRET');
  if (missing.length > 0) {
    log.warn(
      { missing },
      'Atendente de IA no WhatsApp desativado — configure as envs listadas (npm run whatsappai:check)'
    );
  }
}

type CronLog = {
  info: (obj: unknown, msg?: string) => void;
  error: (obj: unknown, msg?: string) => void;
};

let cronsRegistered = false;

function registerCrons(log: CronLog): void {
  // node-cron anexa uma segunda tarefa a cada registro: reentrada aqui
  // duplicaria todas as execuções agendadas.
  if (cronsRegistered) {
    serverLogger.warn('registerCrons chamado novamente — ignorado (já registrado)');
    return;
  }
  cronsRegistered = true;
  const jobs = [
    ['monitor de conexão do WhatsApp', () => scheduleWhatsAppConnectionMonitor(log)],
    ['lembretes de agendamento', () => scheduleAppointmentReminders(log)],
    ['prazos de reservas de produto', () => scheduleProductReservationDeadlines(log)],
    ['publicação de posts', () => schedulePostPublisher(log)],
    ['cobrança pós-trial', () => scheduleTrialCardCharges(log)],
    ['limpeza de logs', () => scheduleCleanOldLogs(log)],
    ['limpeza de sessões', () => scheduleSessionsCleanup(log)],
    ['daily weather log', () => scheduleDailyWeatherLog(log)],
    ['limpeza de QR Codes PIX', () => scheduleCleanupExpiredPix(log)],
    ['reconciliação de estornos', () => scheduleRefundReconciliation(log)],
    ['sincronização de notas fiscais', () => scheduleInvoiceSync(log)],
    ['expiração de depósitos', () => scheduleDepositExpiration(log)],
    ['expiração de waitlist', () => scheduleWaitlistExpiration(log)],
    ['e-mails de lembrete', () => scheduleEmailReminders()],
    ['alertas de atraso de cliente', () => scheduleLateAppointmentsAlert(log)],
    ['push do assistente (briefing/resumo)', () => scheduleOwnerBotPush(log)],
    ['alertas de vencimento de prazo', () => scheduleDeadlineAlerts(log)],
    ['limpeza de importações', () => scheduleDataImportCleanup(log)],
    ['limpeza de exportações', () => scheduleDataExportCleanup(log)],
    ['consolidação de tráfego', () => scheduleTrafficConsolidation(log)],
    ['limpeza de imagens de referência', () => scheduleReferenceImagesCleanup(log)],
  ] as const;

  for (const [name, startJob] of jobs) {
    try {
      startJob();
    } catch (err) {
      serverLogger.error({ err }, `Falha ao iniciar cron de ${name}`);
    }
  }
}

start();
