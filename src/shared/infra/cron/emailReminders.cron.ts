/**
 * Lembretes de término de trial e resumo diário da agenda.
 * Roda diariamente às 09h00 no fuso 'America/Sao_Paulo'.
 *
 * - trialEnding: TRIALING subscritas a terminar em 3 dias exatos.
 * - dailyDigest: agendamentos confirmados para hoje, em formato operacional.
 */

import cron from "node-cron";
import { prisma } from "@/libs/prismaClient";
import { enqueueEmail } from "@/shared/infra/queue/emailQueue";
import { enqueueWhatsApp } from "@/shared/infra/queue";
import { TRIAL_DAYS } from "@/shared/constants/subscription";
import { getFrontendUrl } from '@/shared/constants/env';
import { getOwnerContactForBarbershop } from "@/modules/email/services/ownerContact";
import { getModuleLogger } from "@/shared/utils/logger";
import { getRedisConnection } from "@/shared/infra/queue/redisConnection";
import { spDateKey, withCronLock, type CronLockContext } from "@/shared/infra/redis/cronLock";
import { withCronCorrelation } from "@/shared/utils/correlationContext";

const logger = getModuleLogger("cron:email-reminders");
const TZ = "America/Sao_Paulo";
const TRIAL_WARNING_DAYS = 3;

/** Data YYYY-MM-DD no fuso America/Sao_Paulo. */
function todayInSaoPaulo(offsetDays = 0): string {
  const d = new Date(Date.now() + offsetDays * 86_400_000);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  })
    .format(d)
    .replace(/(\d{4})\/(\d{2})\/(\d{2})/, "$1-$2-$3");
}

// ─── Trial ending ──────────────────────────────────────────────

/** O mesmo aviso do e-mail, no número principal do salão, pelo número da plataforma. */
async function sendTrialEndingWhatsApp(
  sourceId: string,
  shop: { id: string; whatsapp: string | null },
  daysLeft: number
): Promise<void> {
  const phone = shop.whatsapp?.trim();
  const instanceName = process.env.EVOLUTION_INSTANCE_NAME?.trim();
  if (!phone || !instanceName) return;

  const site = getFrontendUrl().replace(/\/+$/, "");
  try {
    await enqueueWhatsApp({
      phone,
      message:
        `⏳ Seu período grátis termina em ${daysLeft} dias.\n\n` +
        `Para continuar usando a agenda e o robô do WhatsApp, mantenha um plano ativo:\n${site}/app/subscription`,
      instanceName,
      platform: true,
      notificationType: "SUBSCRIPTION_TRIAL_ENDING",
      barbershopId: shop.id,
      sourceType: "SUBSCRIPTION",
      sourceId,
      deduplicationKey: `trial-ending-wa:${sourceId}:${daysLeft}`,
    });
  } catch (err) {
    logger.error({ err, sourceId }, "Failed to queue trial-ending WhatsApp");
  }
}

export async function runTrialEndingReminders(ctx?: CronLockContext): Promise<number> {
  const now = new Date();
  const endDateMin = new Date(now);
  endDateMin.setDate(endDateMin.getDate() + TRIAL_WARNING_DAYS);
  endDateMin.setHours(0, 0, 0, 0);

  const endDateMax = new Date(now);
  endDateMax.setDate(endDateMax.getDate() + TRIAL_WARNING_DAYS);
  endDateMax.setHours(23, 59, 59, 999);

  const subscriptions = await prisma.subscription.findMany({
    where: {
      status: "TRIALING",
      endDate: {
        gte: endDateMin,
        lte: endDateMax,
      },
    },
    include: {
      plan: { select: { id: true, name: true, price: true } },
      barbershop: { select: { id: true, whatsapp: true } },
    },
  });

  let sent = 0;
  for (const sub of subscriptions) {
    if (ctx && !ctx.isLockHeld()) {
      logger.warn({ processed: sent }, "Lock de cron perdido — lembretes de trial interrompidos");
      return sent;
    }
    const barbershop = sub.barbershop;
    if (!barbershop) continue;

    const daysLeft = Math.ceil(
      (sub.endDate!.getTime() - now.getTime()) / 86_400_000
    );

    // WhatsApp e e-mail são independentes: a falha de um não segura o outro.
    await sendTrialEndingWhatsApp(sub.id, barbershop, TRIAL_WARNING_DAYS);

    const owner = await getOwnerContactForBarbershop(barbershop.id);
    if (!owner) continue;

    try {
      await enqueueEmail({
        kind: "subscription_trial_ending",
        ownerName: owner.name,
        email: owner.email,
        planName: sub.plan.name,
        amount: sub.plan.price,
        daysLeft,
        deduplicationKey: `trial-ending:${sub.id}:${daysLeft}`,
      });
      sent++;
    } catch (err) {
      logger.error({ err, subscriptionId: sub.id }, "Failed to queue trial-ending reminder");
    }
  }

  if (sent > 0) {
    logger.info({ sent }, "Trial-ending reminders queued");
  }
  return sent;
}

/** Teste grátis sem plano escolhido: conta os dias pela criação do salão. */
export async function runFreeTrialEndingReminders(ctx?: CronLockContext): Promise<void> {
  const from = new Date();
  from.setDate(from.getDate() + TRIAL_WARNING_DAYS - TRIAL_DAYS);
  from.setHours(0, 0, 0, 0);
  const to = new Date(from);
  to.setHours(23, 59, 59, 999);

  const shops = await prisma.barbershop.findMany({
    where: { active: true, createdAt: { gte: from, lte: to }, subscriptions: { none: {} } },
    select: { id: true, whatsapp: true, adminPlanGrant: { select: { revokedAt: true } } },
  });

  for (const shop of shops) {
    if (ctx && !ctx.isLockHeld()) return;
    // Plano liberado pelo admin não vence junto com o teste.
    if (shop.adminPlanGrant && !shop.adminPlanGrant.revokedAt) continue;
    await sendTrialEndingWhatsApp(shop.id, shop, TRIAL_WARNING_DAYS);
  }
}

// ─── Daily digest ─────────────────────────────────────────────

async function runDailyDigest(ctx?: CronLockContext): Promise<number> {
  const today = todayInSaoPaulo(0);

  // Apenas salões com dono ativo e com agendamentos confirmados hoje.
  // Limitamos a 200 salões por execução para evitar sobrecarga de API.
  const shops = await prisma.barbershop.findMany({
    where: {
      appointments: {
        some: { date: new Date(today), status: "CONFIRMED" },
      },
    },
    select: { id: true, name: true },
    take: 200,
  });

  let sent = 0;
  for (const shop of shops) {
    if (ctx && !ctx.isLockHeld()) {
      logger.warn({ processed: sent }, "Lock de cron perdido — resumo diário interrompido");
      return sent;
    }
    const owner = await getOwnerContactForBarbershop(shop.id);
    if (!owner) continue;

    const appointments = await prisma.appointment.findMany({
      where: {
        barbershopId: shop.id,
        date: new Date(today),
        status: "CONFIRMED",
      },
      include: {
        service: { select: { name: true, price: true } },
        staff: { select: { name: true } },
      },
      orderBy: { time: "asc" },
    });

    if (appointments.length === 0) continue;

    const cancelledToday = await prisma.appointment.count({
      where: {
        barbershopId: shop.id,
        date: new Date(today),
        status: "CANCELLED",
        cancellationSource: "CUSTOMER",
      },
    });

    try {
      await enqueueEmail({
        kind: "daily_digest",
        ownerName: owner.name,
        email: owner.email,
        barbershopName: shop.name,
        date: today,
        appointments: appointments.map((a: (typeof appointments)[number]) => ({
          time: a.time,
          clientName: a.customerName,
          serviceName: a.service.name,
          price: a.service.price,
          staffName: a.staff?.name ?? undefined,
        })),
        totalScheduled: appointments.length,
        cancelledToday,
        deduplicationKey: `digest:${shop.id}:${today}`,
      });
      sent++;
    } catch (err) {
      logger.error({ err, barbershopId: shop.id }, "Failed to queue daily digest");
    }
  }

  if (sent > 0) {
    logger.info({ sent }, "Daily digests queued");
  }
  return sent;
}

// ─── Scheduler ────────────────────────────────────────────────

export function scheduleEmailReminders(): void {
  // 18:00 no fuso America/Sao_Paulo = ~21:00 UTC
  // O fuso do salão é lido da configuração `BarbershopEmailSettings` e não
  // desse cron global — cada execução itera os salões e despacha no horário
  // local do salão.
  cron.schedule(
    "0 18 * * *", // 18:00 America/Sao_Paulo
    withCronCorrelation("email-reminders", async () => {
      try {
        const scheduledKey = spDateKey();
        await withCronLock(
          getRedisConnection(),
          { jobName: "email-reminders", scheduledKey },
          async (ctx) => {
            await runTrialEndingReminders(ctx);
            // Uma falha aqui não pode impedir o resumo diário.
            await runFreeTrialEndingReminders(ctx).catch((err) =>
              logger.error({ err }, "Failed to run free-trial reminders")
            );
            if (!ctx.isLockHeld()) {
              logger.warn("Lock de cron perdido — resumo diário não iniciado");
              return;
            }
            await runDailyDigest(ctx);
          }
        );
      } catch (err) {
        logger.error({ err }, "Email reminder cron failed");
      }
    }),
    { timezone: TZ }
  );
  logger.info("Email reminders scheduler registered (18:00 America/Sao_Paulo)");
}
