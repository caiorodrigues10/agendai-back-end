import { prisma } from "@/libs/prismaClient";
import { enqueueWhatsApp } from "@/shared/infra/queue";
import { OwnerBotRepository } from "@/modules/whatsappOwnerBot/ownerBotRepository";
import {
  getOwnerBotPreferences,
  shouldSendOwnerAlert,
} from "@/modules/whatsappOwnerBot/ownerBotPreferences";
import { DEFAULT_SHOP_TIMEZONE } from "@/shared/utils/dateUtils";
import { getFrontendUrl } from "@/shared/constants/env";
import { createPublicAppointmentToken } from "../../services/publicAppointmentToken";
import { getModuleLogger } from "@/shared/utils/logger";
import { isOvernightHours } from "@/modules/barbershops/utils/shopOpenState";
import {
  buildLateClientMessage,
  buildLateStaffMessage,
  civilDayOfWeek,
  civilInstantInTimezone,
  lateAlertDedupKey,
  LATE_IMPATIENT_WINDOW_MINUTES,
  resolveLateAlertLevel,
  LateAlertLevel,
} from "../../services/lateAlerts";

const logger = getModuleLogger("appointments:late-alerts");

export interface LateAlertsReport {
  scanned: number;
  sent: number;
  skipped: number;
  failed: number;
  byLevel: { l1: number; l2: number; l3: number };
}

interface ShopContext {
  timezone: string;
  toleranceMinutes: number;
  closeTime: string | null;
  closeAt: Date | null;
  shopName: string;
  ownerPhone: string | null;
  /** Preferências do assistente permitem o alerta CLIENT_LATE ao dono/loja. */
  ownerAlertAllowed: boolean;
  instanceName: string | null;
  /** Data civil de "hoje" no fuso do salão (yyyy-mm-dd) — o filtro por dia. */
  todayKey: string;
}

/**
 * Varredura de agendamentos atrasados (L1/L2/L3), disparada pelo cron
 * `late-appointments-alert` em agenda configurável (default: 5 minutos).
 * Cada mensagem usa chave de deduplicação late{nível}:{appointmentId} →
 * repetir a varredura é inócuo.
 */
export async function runLateAppointmentAlerts(now = new Date()): Promise<LateAlertsReport> {
  const report: LateAlertsReport = {
    scanned: 0,
    sent: 0,
    skipped: 0,
    failed: 0,
    byLevel: { l1: 0, l2: 0, l3: 0 },
  };

  // Janela larga cobre viradas de fuso; o filtro fino acontece por salão
  // (cada qual com SUA data civil de hoje).
  const dayMs = 86_400_000;
  const candidates = await prisma.appointment.findMany({
    where: {
      status: "CONFIRMED",
      date: { gte: new Date(now.getTime() - dayMs), lte: new Date(now.getTime() + dayMs) },
    },
    select: {
      id: true,
      barbershopId: true,
      customerName: true,
      whatsapp: true,
      time: true,
      date: true,
      clientId: true,
      publicAccessVersion: true,
      service: { select: { name: true } },
    },
  });

  const shopCtx = new Map<string, ShopContext | null>();

  for (const appt of candidates) {
    report.scanned++;
    try {
      let ctx = shopCtx.get(appt.barbershopId);
      if (ctx === undefined) {
        ctx = await loadShopContext(appt.barbershopId, appt.date, now);
        shopCtx.set(appt.barbershopId, ctx);
      }
      if (!ctx) {
        report.skipped++;
        continue;
      }

      // Data civil do agendamento (armazenada como meia-noite UTC do dia) —
      // continua sendo o "hoje" do salão no fuso dele; fora disso, ignora.
      const iso = appt.date.toISOString().slice(0, 10);
      const [y, mo, d] = iso.split("-").map(Number);
      if (ctx.todayKey !== iso) {
        report.skipped++;
        continue;
      }

      const [hh, mm] = (appt.time || "00:00").split(":").map((n) => Number(n) || 0);
      const appointmentAt = civilInstantInTimezone(y, mo, d, hh, mm, ctx.timezone);
      const level = resolveLateAlertLevel({
        now,
        appointmentAt,
        toleranceMinutes: ctx.toleranceMinutes,
        closeAt: ctx.closeAt,
      });
      if (level === 0) {
        report.skipped++;
        continue;
      }

      const lateMinutes = Math.max(
        1,
        Math.round((now.getTime() - appointmentAt.getTime()) / 60_000)
      );
      const impatient =
        ctx.closeAt !== null &&
        now.getTime() < ctx.closeAt.getTime() &&
        ctx.closeAt.getTime() - now.getTime() <= LATE_IMPATIENT_WINDOW_MINUTES * 60_000;

      const manageUrl =
        level === 3
          ? `${getFrontendUrl()}/agendamento/gerenciar?token=${createPublicAppointmentToken(
              appt.id,
              appt.barbershopId,
              appt.publicAccessVersion ?? 1
            )}`
          : null;

      const msgCtx = {
        customerName: appt.customerName,
        shopName: ctx.shopName,
        serviceName: appt.service?.name ?? "",
        scheduledTime: appt.time,
        lateMinutes,
        closeTime: ctx.closeTime,
        manageUrl,
      };

      const clientMessage = buildLateClientMessage(level as 1 | 2 | 3, msgCtx, impatient);
      const staffMessage = buildLateStaffMessage(level as 1 | 2 | 3, msgCtx);
      const key = lateAlertDedupKey(level as 1 | 2 | 3, appt.id);

      // Só conta como enviado o ramo que o provedor/ledger aceitou
      // (SKIPPED no modo active não é envio).
      let sentAny = false;

      // Cliente: só se houver um WhatsApp utilizável e uma instância viva.
      if (appt.whatsapp && appt.whatsapp.trim() && ctx.instanceName) {
        const result = await enqueueWhatsApp({
          phone: appt.whatsapp,
          message: clientMessage,
          instanceName: ctx.instanceName,
          deduplicationKey: `${key}:client`,
          notificationType: notificationTypeFor(level),
          barbershopId: appt.barbershopId,
          clientId: appt.clientId ?? undefined,
          sourceType: "APPOINTMENT",
          sourceId: appt.id,
        });
        if (result?.status !== "SKIPPED") sentAny = true;
      }

      // Dono do salão: destino operacional (alerta de fila → whatsapp do salão),
      // respeitando as preferências do assistente (CLIENT_LATE).
      if (ctx.ownerPhone && ctx.instanceName && ctx.ownerAlertAllowed) {
        const result = await enqueueWhatsApp({
          phone: ctx.ownerPhone,
          message: staffMessage,
          instanceName: ctx.instanceName,
          deduplicationKey: `${key}:staff`,
          notificationType: notificationTypeFor(level),
          barbershopId: appt.barbershopId,
          sourceType: "APPOINTMENT",
          sourceId: appt.id,
        });
        if (result?.status !== "SKIPPED") sentAny = true;
      }

      if (sentAny) {
        report.sent++;
        report.byLevel[`l${level}` as "l1" | "l2" | "l3"]++;
      } else {
        report.skipped++;
      }
    } catch (err) {
      // Um agendamento com problema não aborta o lote (mesma convenção dos lembretes).
      logger.warn({ err, appointmentId: appt.id }, "Falha ao processar alerta de atraso");
      report.failed++;
    }
  }

  return report;
}

function notificationTypeFor(
  level: LateAlertLevel
): "APPOINTMENT_LATE_ALERT" | "APPOINTMENT_LATE_FINAL" | "APPOINTMENT_LATE_CLOSE" {
  if (level === 1) return "APPOINTMENT_LATE_ALERT";
  if (level === 2) return "APPOINTMENT_LATE_FINAL";
  return "APPOINTMENT_LATE_CLOSE";
}

type ShopContextWithDay = ShopContext;

/** Carrega fuso, policy, schedule do dia e dados de contato do salão (cacheado por varredura). */
async function loadShopContext(
  barbershopId: string,
  anyAppointmentDate: Date,
  now: Date
): Promise<ShopContextWithDay | null> {
  const shop = await prisma.barbershop.findUnique({
    where: { id: barbershopId },
    select: {
      name: true,
      whatsapp: true,
      queueAlertPhone: true,
      evolutionInstanceName: true,
      timezone: true,
    },
  });
  if (!shop) return null;

  const timezone = shop.timezone || DEFAULT_SHOP_TIMEZONE;

  // "Hoje" do salão: data civil do agora no fuso dele.
  const todayKey = new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(now);
  const [y, mo, d] = todayKey.split("-").map(Number);
  const dayOfWeek = civilDayOfWeek(y, mo, d);

  const [schedule, policy] = await Promise.all([
    prisma.schedule.findFirst({
      where: { barbershopId, dayOfWeek },
      select: { isOpen: true, openTime: true, closeTime: true },
    }),
    prisma.appointmentPolicy.findUnique({
      where: { barbershopId },
      select: { lateToleranceMinutes: true },
    }),
  ]);

  const closeTime = schedule?.isOpen ? schedule.closeTime : null;
  let closeAt: Date | null = null;
  if (closeTime) {
    const [ch, cm] = closeTime.split(":").map(Number);
    // Expediente que passa da meia-noite (ex.: 09:00–01:00): o fechamento é no dia seguinte.
    const closesNextDay =
      Boolean(schedule?.openTime) && isOvernightHours({ openTime: schedule!.openTime, closeTime });
    closeAt = civilInstantInTimezone(y, mo, closesNextDay ? d + 1 : d, ch || 0, cm || 0, timezone);
  }

  const ownerPrefs = await getOwnerBotPreferences(
    new OwnerBotRepository(),
    barbershopId
  ).catch(() => null);

  return {
    timezone,
    toleranceMinutes: policy?.lateToleranceMinutes ?? 15,
    closeTime,
    closeAt,
    shopName: shop.name,
    ownerPhone: shop.queueAlertPhone?.trim() || shop.whatsapp?.trim() || null,
    ownerAlertAllowed: ownerPrefs ? shouldSendOwnerAlert(ownerPrefs, "CLIENT_LATE") : true,
    instanceName: shop.evolutionInstanceName?.trim() || null,
    todayKey,
  };
}
