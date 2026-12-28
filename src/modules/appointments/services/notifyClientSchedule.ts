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
import { clientNoticeKey } from "./clientNotice";
import { buildLocationBlock } from "./locationBlock";
import { getClientChangePolicy } from "./clientChangePolicy";
import { buildManageLinkBlock, withStaffName } from "./manageLinkBlock";

const logger = getModuleLogger("appointments:notify-client-schedule");

export type ScheduleNoticeKind = "confirmation" | "rescheduled";

export function buildClientScheduleMessage(params: {
  kind: ScheduleNoticeKind;
  clientName: string;
  shopName: string;
  serviceName: string;
  dateTimeFormatted: string;
  address?: string | null;
  city?: string | null;
  staffName?: string | null;
  manageLink?: string;
}): string {
  const shop = params.shopName.trim() || "salão";
  const service = withStaffName(params.serviceName.trim() || "atendimento", params.staffName);
  const body =
    params.kind === "confirmation"
      ? `Seu agendamento na *${shop}* (${service}) está confirmado para *${params.dateTimeFormatted}*.`
      : `Seu agendamento na *${shop}* (${service}) foi remarcado para *${params.dateTimeFormatted}*.`;
  return `Olá, ${firstNameOf(params.clientName) || "cliente"}!\n\n${body}${buildLocationBlock(params.address, params.city)}${params.manageLink ?? ""}\n\nAté lá!`;
}

const CLEARED = { clientNoticeKind: null, clientNoticeRequestedAt: null };

const clearNotice = (id: string) =>
  prisma.appointment.update({ where: { id }, data: CLEARED });

/** Envia o aviso pendente. A pendência só sai quando o WhatsApp aceita a mensagem. */
async function deliver(appointmentId: string): Promise<void> {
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
      modality: true,
      publicAccessVersion: true,
      staff: { select: { name: true } },
      clientNoticeKind: true,
      clientNoticeRequestedAt: true,
      service: { select: { name: true } },
      barbershop: {
        select: {
          name: true,
          address: true,
          city: true,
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
  const requestedAt = appointment?.clientNoticeRequestedAt;
  if (!appointment || !requestedAt) return;
  const kind = appointment.clientNoticeKind as ScheduleNoticeKind;
  const { barbershop: shop, barbershopId } = appointment;
  const timezone = shop.timezone?.trim() || DEFAULT_SHOP_TIMEZONE;
  const phone = normalizeWhatsAppPhone(appointment.whatsapp ?? "");

  // Nunca vai poder ser enviado: cancelado, horário passado ou telefone de preenchimento.
  if (
    appointment.status !== "CONFIRMED" ||
    appointment.source === "IMPORT" ||
    isDemoTenant(barbershopId) ||
    !/^\d{12,15}$/.test(phone) ||
    /0{8,}$/.test(phone) ||
    isAppointmentInPast(appointment.date, appointment.time, timezone)
  ) {
    await clearNotice(appointmentId);
    return;
  }

  // Impedimentos temporários: fica pendente para a próxima rodada.
  const instanceName = process.env.EVOLUTION_INSTANCE_NAME?.trim();
  if (!instanceName) return;
  const trialEnd = new Date(shop.createdAt);
  trialEnd.setDate(trialEnd.getDate() + TRIAL_DAYS);
  if (!shop.active || !subscriptionGrantsAccess(shop.subscriptions[0], new Date(), trialEnd).allowed) return;
  if ((await getPlatformWhatsAppSettings()).outboundPaused) return;

  const result = await enqueueWhatsApp({
    phone,
    message: buildClientScheduleMessage({
      kind,
      clientName: appointment.customerName,
      shopName: shop.name,
      serviceName: appointment.service?.name ?? "",
      staffName: appointment.staff?.name,
      manageLink: buildManageLinkBlock(
        { ...appointment, id: appointmentId },
        await getClientChangePolicy(appointment.barbershopId)
      ),
      dateTimeFormatted: formatAppointmentDateTime(appointment.date, appointment.time),
      // Atendimento remoto não leva o endereço do salão.
      ...((appointment.modality ?? "IN_PERSON") === "IN_PERSON"
        ? { address: shop.address, city: shop.city }
        : {}),
    }),
    instanceName,
    deduplicationKey: clientNoticeKey(appointmentId, kind, requestedAt),
    notificationType: kind === "confirmation" ? "APPOINTMENT_CONFIRMATION" : "APPOINTMENT_RESCHEDULED",
    barbershopId,
    clientId: appointment.clientId ?? undefined,
    sourceType: "APPOINTMENT",
    sourceId: appointmentId,
  });
  // O cliente pediu para não receber: não há o que reenviar.
  if (result?.status === "SKIPPED") await clearNotice(appointmentId);
}

/** Fire-and-forget: falha no aviso nunca derruba o agendamento. */
export async function notifyClientSchedule(
  appointmentId: string,
  kind: ScheduleNoticeKind
): Promise<void> {
  try {
    // Grava primeiro: mesmo que o envio falhe, o aviso fica registrado no banco.
    await prisma.appointment.update({
      where: { id: appointmentId },
      data: { clientNoticeKind: kind, clientNoticeRequestedAt: new Date() },
    });
    await deliver(appointmentId);
  } catch (err) {
    logger.warn({ err, appointmentId, kind }, "Falha ao avisar o cliente sobre o agendamento");
  }
}

/** Reenvia as confirmações e remarcações que o WhatsApp ainda não aceitou. */
export async function retryPendingClientNotices(): Promise<{ retried: number; failed: number }> {
  const pending = await prisma.appointment.findMany({
    where: {
      status: "CONFIRMED",
      // Recém-criado ainda está na primeira tentativa.
      clientNoticeRequestedAt: { lt: new Date(Date.now() - 2 * 60_000) },
      date: { gte: new Date(Date.now() - 2 * 86_400_000) },
    },
    select: { id: true },
    orderBy: [{ date: "asc" }, { time: "asc" }],
    take: 500,
  });
  let failed = 0;
  for (const { id } of pending) {
    try {
      await deliver(id);
    } catch (err) {
      failed++;
      logger.warn({ err, appointmentId: id }, "Falha ao reenviar aviso ao cliente");
    }
  }
  return { retried: pending.length - failed, failed };
}
