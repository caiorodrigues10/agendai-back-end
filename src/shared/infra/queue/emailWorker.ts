import { destravarWorker } from "@/shared/infra/queue/destravarWorker";
import { Worker, Job, UnrecoverableError } from "bullmq";
import { shouldRunWorkers } from "@/shared/config/processRole";
import { container } from "tsyringe";
import { getRedisConnection } from "./redisConnection";
import type { EmailJobData } from "./emailQueue";
import type { IEmailProvider } from "@/shared/container/providers/EmailProvider/IEmailProvider";
import { buildWelcomeEmail } from "@/modules/email/templates/welcomeEmail";
import {
  buildReferralAppliedEmail,
  buildReferralConvertedEmail,
  buildReferralRevokedEmail,
} from "@/modules/email/templates/referralEmails";
import { buildForgotPasswordEmail, buildVerifyEmail } from "@/modules/email/templates/authEmails";
import {
  buildPasswordChangedEmail,
  buildPaymentApprovedEmail,
  buildPaymentFailedEmail,
  buildSubscriptionCanceledEmail,
  buildSubscriptionRenewedEmail,
  buildSubscriptionRenewalFailedEmail,
  buildSubscriptionTrialEndedEmail,
  buildSubscriptionTrialEndingEmail,
  buildDailyDigestEmail,
  buildAppointmentUrgentCancelledEmail,
  buildAppointmentUrgentRescheduledEmail,
  buildProductReservationAlertEmail,
  buildWhatsAppDisconnectedEmail,
  buildWelcomeStaffEmail,
  buildOwnerInviteEmail,
} from "@/modules/email/templates/operationalEmails";
import { getModuleLogger } from "@/shared/utils/logger";
import { categoryForTemplate } from "@/modules/email/services/emailPreferenceService";
import { prisma } from "@/libs/prismaClient";
import { jobCorrelationId } from "@/shared/utils/correlationContext";
import { runWorkerJob } from "./workerConcurrency";

const logger = getModuleLogger('queue:email');

const QUEUE_NAME = "email";
const IDLE_TIMEOUT_MS = 60_000;

export function buildEmailPayload(data: EmailJobData) {
  switch (data.kind) {
    case "welcome":
      return buildWelcomeEmail(data);
    case "welcome_staff":
      return buildWelcomeStaffEmail(data);
    case "owner_invite":
      return buildOwnerInviteEmail(data);
    case "referral_applied":
      return buildReferralAppliedEmail(data);
    case "referral_converted":
      return buildReferralConvertedEmail(data);
    case "referral_revoked":
      return buildReferralRevokedEmail(data);
    case "verify_email":
      return buildVerifyEmail(data);
    case "forgot_password":
      return buildForgotPasswordEmail(data);
    case "password_changed":
      return buildPasswordChangedEmail(data);
    case "payment_approved":
      return buildPaymentApprovedEmail(data);
    case "payment_failed":
      return buildPaymentFailedEmail(data);
    case "subscription_renewed":
      return buildSubscriptionRenewedEmail(data);
    case "subscription_renewal_failed":
      return buildSubscriptionRenewalFailedEmail(data);
    case "subscription_canceled":
      return buildSubscriptionCanceledEmail(data);
    case "subscription_trial_ended":
      return buildSubscriptionTrialEndedEmail(data);
    case "subscription_trial_ending":
      return buildSubscriptionTrialEndingEmail(data);
    case "daily_digest":
      return buildDailyDigestEmail(data);
    case "appointment_urgent_cancelled":
      return buildAppointmentUrgentCancelledEmail(data);
    case "appointment_urgent_rescheduled":
      return buildAppointmentUrgentRescheduledEmail(data);
    case "whatsapp_disconnected":
      return buildWhatsAppDisconnectedEmail(data);
    case "product_reservation_alert":
      return buildProductReservationAlertEmail(data);
    default: {
      const _exhaustive: never = data;
      throw new Error(
        `Unknown email kind: ${(_exhaustive as EmailJobData).kind}`
      );
    }
  }
}

// ─── Logging no painel ─────────────────────────────────────────

/** Grava a entrega no histórico visível do proprietário, sem bloquear o fluxo. */
async function logDeliveryToPanel(
  raw: EmailJobData,
  payload: ReturnType<typeof buildEmailPayload>,
  result: { ok: boolean; providerId?: string; error?: string; skipped?: boolean }
): Promise<void> {
  try {
    const barbershopId = "barbershopId" in raw ? (raw.barbershopId as string) : undefined;
    if (!barbershopId) return;
    const email = "email" in raw ? (raw.email as string) : undefined;
    if (!email) return;

    const masked = `${email[0]}***@${email.split("@")[1]}`;

    await prisma.emailDeliveryLog.create({
      data: {
        barbershopId,
        category: categoryForTemplate(payload.template),
        to: email,
        recipientMasked: masked,
        subject: payload.subject,
        template: payload.template,
        status: result.ok ? (result.skipped ? "SKIPPED" : "SENT") : "FAILED",
        providerId: result.providerId ?? null,
        errorMessage: result.error ?? null,
        attemptCount: 1,
        idempotencyKey: raw.deduplicationKey ?? null,
        sentAt: result.ok && !result.skipped ? new Date() : null,
      },
    });
  } catch (err) {
    logger.warn({ err }, "Falha ao gravar email_delivery_logs — não crítico");
  }
}

let _worker: Worker<EmailJobData> | null = null;
let _idleTimer: ReturnType<typeof setTimeout> | null = null;

let persistent = false;

function resetIdleTimer(): void {
  if (_idleTimer) clearTimeout(_idleTimer);
  if (persistent) return;
  _idleTimer = setTimeout(() => {
    stopEmailWorker();
  }, IDLE_TIMEOUT_MS);
}

function createWorker(): Worker<EmailJobData> {
  const worker = new Worker<EmailJobData>(
    QUEUE_NAME,
    (job: Job<EmailJobData>) =>
      runWorkerJob(
        jobCorrelationId(QUEUE_NAME, job.id, job.data.correlationId),
        async () => {
          if (_idleTimer) clearTimeout(_idleTimer);

          const emailProvider =
            container.resolve<IEmailProvider>("EmailProvider");
          const payload = buildEmailPayload(job.data);
          const result = await emailProvider.send({
            ...payload,
            idempotencyKey: job.data.deduplicationKey ?? `email-${job.id}`,
          });

          // Sincroniza o log do salão: SENT ou FAILED.
          void logDeliveryToPanel(job.data, payload, result);

          if (!result.ok) {
            const DeliveryError = result.errorKind === "PERMANENT" || result.errorKind === "CONFIG"
              ? UnrecoverableError : Error;
            throw new DeliveryError(
              result.error || `Falha ao enviar e-mail ${job.data.kind}`
            );
          }

          resetIdleTimer();
          return result;
        },
      ),
    {
      connection: getRedisConnection(),
      skipVersionCheck: true,
      concurrency: 5,
      limiter: { max: 10, duration: 1000 },
    }
  );

  destravarWorker(worker);
  worker.on("failed", (job, err) => {
    logger.error(
      { err, jobId: job?.id, correlationId: job?.data?.correlationId },
      "Email job failed",
    );
    resetIdleTimer();
  });

  worker.on("ready", () => {
    resetIdleTimer();
  });

  return worker;
}

export const emailWorker = new Proxy({} as Worker<EmailJobData>, {
  get(_t, prop, receiver) {
    if (!_worker) _worker = createWorker();
    const value = Reflect.get(_worker, prop, receiver);
    return typeof value === "function" ? value.bind(_worker) : value;
  },
});

/** Ensure worker is running — chamado pelo enqueue. */
export async function ensureEmailWorker(): Promise<void> {
  if (process.env.VITEST) return;
  if (!shouldRunWorkers()) return;
  if (!_worker) {
    _worker = createWorker();
    logger.info('Email worker started (on-demand)');
  }
  if (_idleTimer) clearTimeout(_idleTimer);
}

export async function startEmailWorker(): Promise<void> {
  if (process.env.VITEST) return;
  persistent = true;
  if (_idleTimer) clearTimeout(_idleTimer);
  if (!_worker) _worker = createWorker();
  logger.info('Email worker started');
}

export async function stopEmailWorker(): Promise<void> {
  persistent = false;
  if (_idleTimer) {
    clearTimeout(_idleTimer);
    _idleTimer = null;
  }
  if (_worker) {
    await _worker.close();
    _worker = null;
    logger.info('Email worker stopped (idle)');
  }
}
