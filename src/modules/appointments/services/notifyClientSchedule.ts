import { prisma } from "@/libs/prismaClient";
import { enqueueWhatsApp } from "@/shared/infra/queue";
import { getModuleLogger } from "@/shared/utils/logger";
import { normalizeWhatsAppPhone } from "@/shared/services/evolutionApiService";
import { getPlatformWhatsAppSettings } from "@/shared/services/platformWhatsAppSettings";
import { TRIAL_DAYS } from "@/shared/constants/subscription";
import { subscriptionGrantsAccess } from "@/shared/utils/subscriptionAccess";
import { DEFAULT_SHOP_TIMEZONE } from "@/modules/financial/ledger/shopTime";
import {
  firstNameOf,
  formatAppointmentDateTime,
  isAppointmentInPast,
  isDemoTenant,
  toCalendarYmd,
} from "./notifyClientCancellation";

const logger = getModuleLogger("appointments:notify-client-schedule");

export type ScheduleNoticeKind = "confirmation" | "rescheduled";

export function buildClientScheduleMessage(params: {
  kind: ScheduleNoticeKind;
  clientName: string;
  shopName: string;
  serviceName: string;
  dateTimeFormatted: string;
}): string {
  const shop = params.shopName.trim() || "salão";
  const service = params.serviceName.trim() || "atendimento";
  const body =
    params.kind === "confirmation"
      ? `Seu agendamento na *${shop}* (${service}) está confirmado para *${params.dateTimeFormatted}*.`
      : `Seu agendamento na *${shop}* (${service}) foi remarcado para *${params.dateTimeFormatted}*.`;
  return `Olá, ${firstNameOf(params.clientName) || "cliente"}!\n\n${body}\n\nAté lá!`;
}

async function send(appointmentId: string, kind: ScheduleNoticeKind): Promise<void> {
  const appointment = await prisma.appointment.findUnique({
    where: { id: appointmentId },
    select: {
      barbershopId: true,
      clientId: true,
      customerName: true,
      whatsapp: true,
      date: true,
      time: true,
      status: true,
      source: true,
      updatedAt: true,
      service: { select: { name: true } },
      barbershop: {
        select: {
          name: true,
          active: true,
          createdAt: true,
          timezone: true,
          evolutionInstanceName: true,
          subscriptions: {
            select: { status: true, endDate: true, asaasCreditCardToken: true },
            orderBy: { createdAt: "desc" },
            take: 1,
          },
        },
      },
    },
  });
  if (!appointment || appointment.status !== "CONFIRMED" || appointment.source === "IMPORT") return;
  const { barbershop: shop, barbershopId } = appointment;
  const instanceName = shop.evolutionInstanceName?.trim();
  if (!instanceName || isDemoTenant(barbershopId)) return;

  const phone = normalizeWhatsAppPhone(appointment.whatsapp ?? "");
  // Telefone de preenchimento (só zeros) não recebe mensagem.
  if (!/^\d{12,15}$/.test(phone) || /0{8,}$/.test(phone)) return;

  const timezone = shop.timezone?.trim() || DEFAULT_SHOP_TIMEZONE;
  if (isAppointmentInPast(appointment.date, appointment.time, timezone)) return;

  const trialEnd = new Date(shop.createdAt);
  trialEnd.setDate(trialEnd.getDate() + TRIAL_DAYS);
  if (!shop.active || !subscriptionGrantsAccess(shop.subscriptions[0], new Date(), trialEnd).allowed) return;
  if ((await getPlatformWhatsAppSettings()).outboundPaused) return;

  const day = toCalendarYmd(appointment.date);
  await enqueueWhatsApp({
    phone,
    message: buildClientScheduleMessage({
      kind,
      clientName: appointment.customerName,
      shopName: shop.name,
      serviceName: appointment.service?.name ?? "",
      dateTimeFormatted: formatAppointmentDateTime(appointment.date, appointment.time),
    }),
    instanceName,
    deduplicationKey:
      kind === "confirmation"
        ? `appt-confirm:${appointmentId}`
        : `appt-resched-client:${appointmentId}:${day}:${appointment.time}:${appointment.updatedAt.getTime()}`,
    notificationType: kind === "confirmation" ? "APPOINTMENT_CONFIRMATION" : "APPOINTMENT_RESCHEDULED",
    barbershopId,
    clientId: appointment.clientId ?? undefined,
    sourceType: "APPOINTMENT",
    sourceId: appointmentId,
  });
}

/** Fire-and-forget: falha no aviso nunca derruba o agendamento. */
export async function notifyClientSchedule(
  appointmentId: string,
  kind: ScheduleNoticeKind
): Promise<void> {
  try {
    await send(appointmentId, kind);
  } catch (err) {
    logger.warn({ err, appointmentId, kind }, "Falha ao avisar o cliente sobre o agendamento");
  }
}
