import { instanceForPhone } from "@/shared/services/platformNumbers";
import { prisma } from "@/libs/prismaClient";
import { enqueueWhatsApp, type WhatsAppJobData } from "@/shared/infra/queue";
import { getModuleLogger } from "@/shared/utils/logger";
import { normalizeWhatsAppPhone } from "@/shared/services/evolutionApiService";
import {
  hashNotificationDestination,
  maskPhone,
} from "@/modules/notifications/services/notificationSecurity";
import { hasOwnerBotAccess } from "@/modules/whatsappOwnerBot/ownerBotSubscription";
import {
  getOwnerBotPreferences,
  shouldSendOwnerAlert,
} from "@/modules/whatsappOwnerBot/ownerBotPreferences";
import { OwnerBotRepository } from "@/modules/whatsappOwnerBot/ownerBotRepository";
import { ownerBotSafeLogError } from "@/modules/whatsappOwnerBot/ownerBotPrivacy";
import { getShopTimezone, shopDateTimeInstant } from "@/modules/financial/ledger/shopTime";
import { getPlatformWhatsAppSettings } from "@/shared/services/platformWhatsAppSettings";
import {
  evaluateBarbershopAccess,
  type BarbershopAccessDecision,
} from "@/shared/services/barbershopAccessPolicy";
import {
  NON_NOTIFIABLE_STATUSES,
  firstNameOf,
  formatAppointmentDateTime,
  isAppointmentInPast,
  isDemoTenant,
  sanitizeCancellationReason,
  toCalendarYmd,
} from "./notifyClientCancellation";

const logger = getModuleLogger("appointments:notify-owner-cancellation");

/**
 * Janela de urgência: cancelamento "em cima da hora" (< 24h).
 * O mesmo corte usado pelo e-mail urgente já existente no produto.
 */
export const URGENT_CANCELLATION_WINDOW_MS = 24 * 60 * 60 * 1000;

const ownerBotRepository = new OwnerBotRepository();

/**
 * Tipo de notificação do aviso ao DONO.
 *
 * Tipo **próprio** (não é o `APPOINTMENT_CANCELED` do aviso ao cliente): as duas
 * audiências têm preferências independentes, então desligar "aviso ao cliente"
 * não desliga "aviso ao dono" (e vice-versa).
 */
export const OWNER_CANCELLATION_NOTIFICATION_TYPE = "APPOINTMENT_CANCELED_OWNER";

export interface NotifyOwnerCancellationInput {
  appointmentId: string;
  barbershopId: string;
  /** Nome do cliente que cancelou (apenas o primeiro nome vai na mensagem). */
  clientName: string;
  serviceName: string;
  shopName?: string | null;
  /** Dia civil do agendamento (sem conversão de fuso). */
  appointmentDate: Date | string;
  /** Hora do salão (`HH:mm`), sem conversão de fuso. */
  appointmentTime: string;
  /** Status do agendamento **antes** do cancelamento (snapshot). */
  appointmentStatus?: string | null;
  /** Motivo informado pelo cliente (quando houver). */
  reason?: string | null;
}

export interface NotifyOwnerCancellationDeps {
  /** Relógio de referência (testes determinísticos). */
  now?: () => Date;
  /** Revalida assinatura/trial/grant e CPF de cada owner destinatário. */
  evaluateAccess?: (input: {
    barbershopId: string;
    userId?: string | null;
    role?: string | null;
    requirements?: Array<"SUBSCRIPTION" | "DASHBOARD" | "PRODUCTS_INVENTORY">;
    now?: Date;
  }) => Promise<BarbershopAccessDecision>;
}

/**
 * `true` quando o agendamento está dentro da janela de 24h.
 * O instante é montado no fuso do salão (nunca no fuso do servidor).
 */
export function isUrgentCancellation(
  date: Date | string,
  time: string,
  timezone: string,
  now: Date = new Date()
): boolean {
  const instant = shopDateTimeInstant(toCalendarYmd(date), time, timezone);
  if (!instant) return false;
  const msUntil = instant.getTime() - now.getTime();
  return msUntil >= 0 && msUntil < URGENT_CANCELLATION_WINDOW_MS;
}

/**
 * Mensagem de cancelamento enviada ao DONO do salão.
 *
 * pt-BR, neutra (sem emoji de segmento), com o primeiro nome do cliente,
 * serviço, data/hora do salão, motivo informado (sanitizado) e o destaque
 * de urgência quando o cancelamento é em cima da hora (<24h).
 */
export function buildOwnerCancellationMessage(params: {
  clientName: string;
  shopName?: string | null;
  serviceName: string;
  dateTimeFormatted: string;
  reason?: string | null;
  urgent?: boolean;
}): string {
  const { clientName, shopName, serviceName, dateTimeFormatted, reason, urgent } = params;

  const name = firstNameOf(clientName) || "cliente";
  const shop = (shopName ?? "").trim();
  const service = serviceName.trim() || "atendimento";
  const place = shop ? ` na *${shop}*` : "";
  const sanitizedReason = reason ? sanitizeCancellationReason(reason) : "";
  const reasonLine = sanitizedReason ? `\n\nMotivo informado pelo cliente: ${sanitizedReason}` : "";

  const header = urgent
    ? "*Cancelamento com menos de 24 horas — a agenda precisa ser reorganizada.*"
    : "Cancelamento de agendamento";

  const body =
    `*${name}* cancelou o agendamento de *${service}*${place}, ` +
    `marcado para ${dateTimeFormatted}.`;

  const footer = urgent
    ? "O horário foi liberado na agenda — vale abrir a vaga para outro cliente."
    : "O horário foi liberado na agenda.";

  return `${header}\n\n${body}${reasonLine}\n\n${footer}`;
}

/**
 * Chave de idempotência do aviso ao dono.
 *
 * Base `appt-cancel-owner:{appointmentId}` + sufixo por destinatário
 * (hash do telefone). O sufixo é necessário porque um salão pode ter
 * **vários** números vinculados: sem ele, o ledger trataria o 2º envio
 * como duplicata do 1º e apenas um dono receberia o aviso.
 */
export function buildOwnerCancellationKey(appointmentId: string, destinationHash: string): string {
  return `appt-cancel-owner:${appointmentId}:${destinationHash.slice(0, 16)}`;
}

async function notifyOwnerCancellationInternal(
  params: NotifyOwnerCancellationInput,
  deps: NotifyOwnerCancellationDeps
): Promise<void> {
  const {
    appointmentId,
    barbershopId,
    clientName,
    serviceName,
    shopName,
    appointmentDate,
    appointmentTime,
    appointmentStatus,
    reason,
  } = params;

  const now = deps.now?.() ?? new Date();
  const evaluateAccess = deps.evaluateAccess ?? evaluateBarbershopAccess;

  // Guarda de tenants de demonstração/showcase (mesma do aviso ao cliente).
  if (isDemoTenant(barbershopId)) {
    logger.info(
      { appointmentId, barbershopId, reason: "DEMO_TENANT" },
      "Cancelamento não notificado ao dono (tenant demo/showcase)"
    );
    return;
  }

  // Agendamento já encerrado: não há nada a comunicar.
  if (appointmentStatus && NON_NOTIFIABLE_STATUSES.has(appointmentStatus)) {
    logger.info(
      {
        appointmentId,
        barbershopId,
        reason: "APPOINTMENT_NOT_NOTIFIABLE",
        status: appointmentStatus,
      },
      "Cancelamento não notificado ao dono: agendamento já encerrado"
    );
    return;
  }

  // Fuso do salão — usado na guarda de "já passou" e na janela de urgência.
  const timezone = await getShopTimezone(barbershopId);

  // Horário já passado no fuso do salão: cancelar não muda nada.
  if (isAppointmentInPast(appointmentDate, appointmentTime, timezone, now)) {
    logger.info(
      { appointmentId, barbershopId, reason: "APPOINTMENT_IN_PAST", timezone },
      "Cancelamento não notificado ao dono: horário do agendamento já passou"
    );
    return;
  }

  // Plano/assinatura: mesma regra de acesso do assistente (robô do dono).
  if (!(await hasOwnerBotAccess(barbershopId))) {
    logger.warn(
      { appointmentId, barbershopId },
      "Cancelamento não notificado ao dono: plano/assinatura sem acesso ao assistente"
    );
    return;
  }

  // Preferência do salão para este tipo de notificação (audiência SHOP).
  const preference = await prisma.notificationPreference.findUnique({
    where: {
      barbershopId_channel_type: {
        barbershopId,
        channel: "WHATSAPP",
        type: OWNER_CANCELLATION_NOTIFICATION_TYPE,
      },
    },
    select: { enabled: true },
  });
  if (preference && !preference.enabled) {
    logger.info(
      { appointmentId, barbershopId, reason: "PREFERENCE_DISABLED" },
      "Cancelamento não notificado ao dono: preferência desativada"
    );
    return;
  }

  // Preferências do assistente do dono (enabled/blocked/alertsEnabled/tipo):
  // dono que desligou alertas no bot não recebe nem por este canal.
  // Falha de leitura não derruba o aviso (mesma degradação dos demais gates).
  const ownerPrefs = await getOwnerBotPreferences(ownerBotRepository, barbershopId).catch(
    () => null
  );
  if (ownerPrefs && !shouldSendOwnerAlert(ownerPrefs, "CANCELLATION")) {
    logger.info(
      { appointmentId, barbershopId, reason: "OWNER_BOT_PREFERENCE_DISABLED" },
      "Cancelamento não notificado ao dono: alertas do assistente desativados"
    );
    return;
  }

  // Kill switch / pausa global dos envios de WhatsApp.
  const platformSettings = await getPlatformWhatsAppSettings();
  if (platformSettings.outboundPaused || !platformSettings.ownerBotGloballyEnabled) {
    logger.warn(
      {
        appointmentId,
        barbershopId,
        reason: platformSettings.outboundPaused ? "OUTBOUND_PAUSED" : "OWNER_BOT_DISABLED",
      },
      "Cancelamento não notificado ao dono: envios de WhatsApp pausados"
    );
    return;
  }

  // Destino: números vinculados ao robô do dono. Cada owner é revalidado
  // individualmente para não entregar dados a um CPF bloqueado.
  const recipients = await ownerBotRepository.findActiveOwnerRecipientsByShop(barbershopId);
  if (!recipients.length) {
    logger.info(
      { appointmentId, barbershopId, reason: "NO_OWNER_PHONE" },
      "Cancelamento não notificado ao dono: nenhum número vinculado"
    );
    return;
  }

  const phones: string[] = [];
  const seenPhones = new Set<string>();
  for (const recipient of recipients) {
    const rawPhone = recipient.normalizedPhone.trim();
    if (!rawPhone || seenPhones.has(rawPhone)) continue;
    seenPhones.add(rawPhone);
    try {
      const access = await evaluateAccess({
        barbershopId,
        userId: recipient.userId,
        role: "OWNER",
        requirements: ["SUBSCRIPTION"],
        now,
      });
      if (!access.allowed) {
        logger.warn(
          { appointmentId, barbershopId, userId: recipient.userId, code: access.code },
          "Cancelamento não notificado ao dono: acesso bloqueado"
        );
        continue;
      }
      phones.push(rawPhone);
    } catch {
      logger.warn(
        { appointmentId, barbershopId, userId: recipient.userId },
        "Cancelamento não notificado ao dono: falha ao revalidar acesso"
      );
    }
  }
  if (!phones.length) {
    logger.info(
      { appointmentId, barbershopId, reason: "NO_ELIGIBLE_OWNER" },
      "Cancelamento não notificado ao dono: nenhum destinatário elegível"
    );
    return;
  }

  const urgent = isUrgentCancellation(appointmentDate, appointmentTime, timezone, now);
  const message = buildOwnerCancellationMessage({
    clientName,
    shopName,
    serviceName,
    dateTimeFormatted: formatAppointmentDateTime(appointmentDate, appointmentTime),
    reason,
    urgent,
  });

  for (const rawPhone of phones) {
    try {
      const phone = normalizeWhatsAppPhone(rawPhone ?? "");
      if (!/^\d{12,15}$/.test(phone)) {
        logger.warn(
          { appointmentId, barbershopId, phone: maskPhone(rawPhone ?? "") },
          "Cancelamento não notificado: número do dono inválido"
        );
        continue;
      }

      // Opt-out/supressão do destinatário (mesmo escopo global/salão).
      const destinationHash = hashNotificationDestination(phone);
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
          "Cancelamento não notificado ao dono: destinatário com opt-out"
        );
        continue;
      }

      const job: WhatsAppJobData = {
        phone,
        message,
        // O aviso ao dono sai SEMPRE pela instância da plataforma.
        platform: true,
        instanceName: await instanceForPhone(phone),
        deduplicationKey: buildOwnerCancellationKey(appointmentId, destinationHash),
        notificationType: OWNER_CANCELLATION_NOTIFICATION_TYPE,
        barbershopId,
        sourceType: "APPOINTMENT",
        sourceId: appointmentId,
      };
      await enqueueWhatsApp(job);

      logger.info(
        { appointmentId, barbershopId, phone: maskPhone(phone), urgent },
        "Aviso de cancelamento enfileirado para o dono"
      );
    } catch (err) {
      // Um destinatário com problema não impede os demais.
      logger.warn(
        { err: ownerBotSafeLogError(err), appointmentId, barbershopId },
        "Falha ao preparar aviso de cancelamento para um dono"
      );
    }
  }
}

/**
 * Avisa o dono do salão que o CLIENTE cancelou o agendamento.
 *
 * Fire-and-forget: falha no envio NÃO derruba o cancelamento.
 * Reusa as mesmas guardas do aviso ao cliente (tenant demo, status
 * encerrado, horário passado, plano/assinatura, preferência do salão,
 * kill switch/pausa global e opt-out do destinatário).
 */
export async function notifyOwnerCancellation(
  params: NotifyOwnerCancellationInput,
  deps: NotifyOwnerCancellationDeps = {}
): Promise<void> {
  try {
    await notifyOwnerCancellationInternal(params, deps);
  } catch (error) {
    logger.error(
      {
        err: ownerBotSafeLogError(error),
        appointmentId: params.appointmentId,
        barbershopId: params.barbershopId,
      },
      "Falha ao preparar aviso de cancelamento para o dono"
    );
  }
}
