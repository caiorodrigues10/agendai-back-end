import { prisma } from "@/libs/prismaClient";
import { enqueueWhatsApp } from "@/shared/infra/queue";
import { getModuleLogger } from "@/shared/utils/logger";
import { normalizeWhatsAppPhone } from "@/shared/services/evolutionApiService";
import {
  hashNotificationDestination,
  maskPhone,
} from "@/modules/notifications/services/notificationSecurity";
import { TRIAL_DAYS } from "@/shared/constants/subscription";
import { subscriptionGrantsAccess } from "@/shared/utils/subscriptionAccess";
import { getFrontendUrl } from "@/shared/constants/env";
import {
  DEFAULT_SHOP_TIMEZONE,
  shopDateTimeInstant,
} from "@/modules/financial/ledger/shopTime";

const logger = getModuleLogger("appointments:notify-client-cancellation");

/**
 * Prefixos de tenants de demonstração/showcase que NÃO devem receber envios reais.
 * - Seed demo: prefixo "d0000000" (inclui d0000000-0000-4000-8000-000000000001).
 * - Demo Showcase: prefixo "d1a0b0" (scripts/seed-demo-showcase.ts).
 */
const DEMO_TENANT_PREFIXES = ["d0000000", "d1a0b0"] as const;

/**
 * Status que nunca geram aviso ao cliente: o agendamento já está encerrado
 * (cancelado, concluído ou falta), então "cancelar" é apenas um ajuste de
 * estado no painel — não há mais nada a comunicar.
 */
export const NON_NOTIFIABLE_STATUSES = new Set(["CANCELLED", "COMPLETED", "NO_SHOW"]);

export function isDemoTenant(barbershopId: string): boolean {
  return DEMO_TENANT_PREFIXES.some((prefix) => barbershopId.startsWith(prefix));
}

/** Dia civil (`YYYY-MM-DD`) do agendamento, sem conversão de fuso. */
export function toCalendarYmd(date: Date | string): string {
  return date instanceof Date ? date.toISOString().slice(0, 10) : date.trim().slice(0, 10);
}

/**
 * `true` quando o horário do agendamento já passou no fuso do salão.
 * Dados inválidos de data/hora não são tratados como passado (não bloqueiam
 * o aviso por falta de informação).
 */
export function isAppointmentInPast(
  date: Date | string,
  time: string,
  timezone: string,
  now: Date = new Date(),
): boolean {
  const instant = shopDateTimeInstant(toCalendarYmd(date), time, timezone);
  return instant ? instant.getTime() <= now.getTime() : false;
}

/** Primeiro nome do cliente (saudação neutra e próxima). */
export function firstNameOf(name: string): string {
  const trimmed = name?.trim() ?? "";
  if (!trimmed) return "";
  return trimmed.split(/\s+/)[0];
}

/**
 * Sanitiza o motivo para uso seguro no WhatsApp:
 * - remove quebras de linha;
 * - remove URLs;
 * - limita a 300 caracteres.
 */
export function sanitizeCancellationReason(reason: string): string {
  let cleaned = reason.trim().replace(/\s+/g, " ");
  cleaned = cleaned.replace(/\b(?:https?:\/\/|www\.)\S+/gi, "");
  cleaned = cleaned.replace(/\s+/g, " ").trim();
  if (cleaned.length > 300) cleaned = `${cleaned.slice(0, 297)}...`;
  return cleaned;
}

/**
 * Formata o dia civil e a hora do salão diretamente dos campos gravados.
 *
 * `appointment.date` representa um dia calendário (o Prisma o guarda como
 * meia-noite UTC), enquanto `appointment.time` já é o relógio do salão.
 * Portanto, não existe conversão de fuso neste ponto: o texto YYYY-MM-DD e o
 * HH:mm são formatados como vieram, em qualquer TZ do processo.
 */
export function formatAppointmentDateTime(
  date: Date | string,
  time: string,
): string {
  const ymd = toCalendarYmd(date);
  const [year, month, day] = ymd.split("-");
  const timeMatch = /^(\d{1,2}):(\d{2})/.exec(time.trim());
  const hour = timeMatch?.[1]?.padStart(2, "0") ?? time.trim();
  const minute = timeMatch?.[2] ?? "";

  return `${day}/${month}/${year} às ${minute ? `${hour}:${minute}` : hour}`;
}

/**
 * Link público de remarcação no mesmo formato montado pelo app:
 * `/queue/:id?tab=appointments`.
 */
export function buildPublicBookingUrl(barbershopId: string): string {
  const id = barbershopId.trim();
  if (!id) return "";
  return `${getFrontendUrl()}/queue/${encodeURIComponent(id)}?tab=appointments`;
}

/**
 * Constrói a mensagem de cancelamento para o cliente.
 * pt-BR, cordial, curta e sem emojis/segmentação comercial.
 */
export function buildClientCancellationMessage(params: {
  clientName: string;
  shopName: string;
  serviceName: string;
  dateTimeFormatted: string;
  reason?: string | null;
  publicBookingUrl?: string | null;
}): string {
  const {
    clientName,
    shopName,
    serviceName,
    dateTimeFormatted,
    reason,
    publicBookingUrl,
  } = params;
  const sanitizedReason = reason ? sanitizeCancellationReason(reason) : "";
  const reasonLine = sanitizedReason ? `\n\nMotivo: ${sanitizedReason}` : "";
  const bookingUrl = publicBookingUrl?.trim() ?? "";
  const rescheduleLine = bookingUrl
    ? `\n\nVocê pode remarcar quando quiser: ${bookingUrl}`
    : "";

  return (
    `Olá, ${firstNameOf(clientName) || "cliente"}!\n\n` +
    `Seu agendamento na *${shopName.trim() || "salão"}* (${serviceName.trim() || "atendimento"}) marcado para ${dateTimeFormatted} foi cancelado.` +
    `${reasonLine}${rescheduleLine}\n\n` +
    `Se tiver dúvidas, estamos à disposição.`
  );
}

export interface NotifyClientCancellationInput {
  appointmentId: string;
  barbershopId: string;
  clientId?: string | null;
  clientName: string;
  clientPhone: string;
  shopName?: string | null;
  serviceName: string;
  appointmentDate: Date | string;
  appointmentTime: string;
  /** Status do agendamento **antes** do cancelamento (snapshot do painel). */
  appointmentStatus?: string | null;
  reason?: string | null;
  publicBookingUrl: string | null;
}

async function notifyClientCancellationInternal(
  params: NotifyClientCancellationInput,
): Promise<void> {
  const {
    appointmentId,
    barbershopId,
    clientId,
    clientName,
    clientPhone,
    shopName,
    serviceName,
    appointmentDate,
    appointmentTime,
    appointmentStatus,
    reason,
    publicBookingUrl,
  } = params;

  // Guarda de tenants de demonstração/showcase.
  if (isDemoTenant(barbershopId)) {
    logger.info(
      { appointmentId, barbershopId, reason: "DEMO_TENANT" },
      "Cancelamento de cliente não notificado (tenant demo/showcase)",
    );
    return;
  }

  // Agendamento já encerrado (cancelado/concluído/falta): não há aviso a enviar.
  if (appointmentStatus && NON_NOTIFIABLE_STATUSES.has(appointmentStatus)) {
    logger.info(
      { appointmentId, barbershopId, reason: "APPOINTMENT_NOT_NOTIFIABLE", status: appointmentStatus },
      "Cancelamento de cliente não notificado: agendamento já encerrado",
    );
    return;
  }

  // Valida e normaliza o telefone com o helper canônico do WhatsApp.
  const normalizedPhone = normalizeWhatsAppPhone(clientPhone ?? "");
  if (!/^\d{12,15}$/.test(normalizedPhone)) {
    logger.warn(
      { appointmentId, barbershopId, phone: maskPhone(clientPhone ?? "") },
      "Cancelamento não notificado: telefone do cliente inválido",
    );
    return;
  }

  // Uma única leitura reúne o nome (fallback), a instância, o fuso e a assinatura.
  const shop = await prisma.barbershop.findUnique({
    where: { id: barbershopId },
    select: {
      name: true,
      active: true,
      createdAt: true,
      timezone: true,
      evolutionInstanceName: true,
      subscriptions: {
        select: {
          status: true,
          endDate: true,
          asaasCreditCardToken: true,
        },
        orderBy: { createdAt: "desc" },
        take: 1,
      },
    },
  });

  const instanceName = process.env.EVOLUTION_INSTANCE_NAME?.trim();
  if (!instanceName) {
    logger.warn(
      { appointmentId, barbershopId },
      "Cancelamento não notificado: instância WhatsApp do salão não configurada",
    );
    return;
  }

  // Agendamento que já passou (data/hora anterior a agora no fuso do salão):
  // cancelar não muda nada para o cliente — não faz sentido avisar.
  const shopTimezone = shop?.timezone?.trim() || DEFAULT_SHOP_TIMEZONE;
  if (isAppointmentInPast(appointmentDate, appointmentTime, shopTimezone)) {
    logger.info(
      { appointmentId, barbershopId, reason: "APPOINTMENT_IN_PAST", timezone: shopTimezone },
      "Cancelamento de cliente não notificado: horário do agendamento já passou",
    );
    return;
  }

  // Mesmo gate de trial/assinatura usado pelas operações do produto.
  // O envio de WhatsApp por tenant exige acesso vigente.
  if (shop) {
    const trialEnd = new Date(shop.createdAt);
    trialEnd.setDate(trialEnd.getDate() + TRIAL_DAYS);
    const access = subscriptionGrantsAccess(
      shop.subscriptions[0],
      new Date(),
      trialEnd,
    );
    if (!shop.active || !access.allowed) {
      logger.warn(
        { appointmentId, barbershopId },
        "Cancelamento não notificado: plano/assinatura do WhatsApp sem acesso",
      );
      return;
    }
  }

  // Preferência do salão para este tipo de notificação.
  const preference = await prisma.notificationPreference.findUnique({
    where: {
      barbershopId_channel_type: {
        barbershopId,
        channel: "WHATSAPP",
        type: "APPOINTMENT_CANCELED",
      },
    },
    select: { enabled: true },
  });
  if (preference && !preference.enabled) {
    logger.info(
      { appointmentId, barbershopId, reason: "PREFERENCE_DISABLED" },
      "Cancelamento de cliente não notificado: preferência desativada",
    );
    return;
  }

  // Opt-out/supressão do destinatário, no mesmo escopo global/salão usado pelo
  // ledger de notificações. A chave é um HMAC; o telefone não é persistido.
  const destinationHash = hashNotificationDestination(normalizedPhone);
  const suppression = await prisma.notificationSuppression.findFirst({
    where: {
      scopeKey: { in: ["global", barbershopId] },
      channel: "WHATSAPP",
      destinationHash,
      active: true,
    },
    select: { id: true },
  });
  if (suppression) {
    logger.info(
      { appointmentId, barbershopId, reason: "DESTINATION_SUPPRESSED" },
      "Cancelamento de cliente não notificado: destinatário com opt-out",
    );
    return;
  }

  // Kill switch global da plataforma.
  try {
    const { getPlatformWhatsAppSettings } = await import(
      "@/shared/services/platformWhatsAppSettings"
    );
    const platformSettings = await getPlatformWhatsAppSettings();
    if (platformSettings.outboundPaused) {
      logger.warn(
        { appointmentId, barbershopId },
        "Cancelamento não notificado: envios WhatsApp pausados globalmente",
      );
      return;
    }
  } catch {
    // Falha segura: segue e deixa o worker/fila tratar a configuração.
  }

  const dateTimeFormatted = formatAppointmentDateTime(
    appointmentDate,
    appointmentTime,
  );
  const message = buildClientCancellationMessage({
    clientName,
    shopName: shopName?.trim() || shop?.name?.trim() || "",
    serviceName,
    dateTimeFormatted,
    reason,
    publicBookingUrl,
  });

  const idempotencyKey = `appt-cancel-client:${appointmentId}`;
  await enqueueWhatsApp({
    phone: normalizedPhone,
    message,
    instanceName,
    deduplicationKey: idempotencyKey,
    notificationType: "APPOINTMENT_CANCELED",
    barbershopId,
    clientId: clientId ?? undefined,
    sourceType: "APPOINTMENT",
    sourceId: appointmentId,
  });

  logger.info(
    { appointmentId, barbershopId, phone: maskPhone(normalizedPhone) },
    "Aviso de cancelamento enfileirado para o cliente",
  );
}

/**
 * Notifica o cliente sobre o cancelamento do agendamento pelo dono/equipe.
 * Fire-and-forget: falha no envio NÃO derruba o cancelamento.
 *
 * As checagens abaixo são explícitas porque o caminho legado da fila não usa
 * `scheduleNotification` (que faz parte do ledger V2). Elas valem também no
 * modo `NOTIFICATION_V2_MODE=disabled`, sem alterar o `scheduleNotification`.
 */
export async function notifyClientCancellation(
  params: NotifyClientCancellationInput,
): Promise<void> {
  try {
    await notifyClientCancellationInternal(params);
  } catch (error) {
    logger.error(
      { err: error, appointmentId: params.appointmentId, barbershopId: params.barbershopId },
      "Falha ao preparar aviso de cancelamento para o cliente",
    );
  }
}
