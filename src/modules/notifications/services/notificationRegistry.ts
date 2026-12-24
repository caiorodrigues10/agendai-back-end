export const NOTIFICATION_TYPES = [
  "AUTH_VERIFY_EMAIL",
  "AUTH_WELCOME",
  "AUTH_FORGOT_PASSWORD",
  "AUTH_PASSWORD_CHANGED",
  "AUTH_WELCOME_STAFF",
  "REFERRAL_APPLIED",
  "REFERRAL_CONVERTED",
  "REFERRAL_REVOKED",
  "QUEUE_JOINED_SHOP_ALERT",
  "QUEUE_CAPACITY_ALERT",
  "QUEUE_JOINED_CLIENT",
  "QUEUE_POSITION",
  "QUEUE_CALLED",
  "QUEUE_CANCELED",
  "APPOINTMENT_CONFIRMATION",
  "APPOINTMENT_RESCHEDULED",
  "APPOINTMENT_REMINDER",
  "APPOINTMENT_QUEUE_UPDATE",
  "APPOINTMENT_CANCELED",
  "APPOINTMENT_CANCELED_OWNER",
  "APPOINTMENT_COMPLETED",
  "APPOINTMENT_URGENT_CANCELLED",
  "APPOINTMENT_URGENT_RESCHEDULED",
  "APPOINTMENT_LATE_ALERT",
  "APPOINTMENT_LATE_FINAL",
  "APPOINTMENT_LATE_CLOSE",
  "REVIEW_REQUESTED",
  "NPS_SURVEY",
  "CRM_CAMPAIGN",
  "FIADO_CHARGE",
  "PRODUCT_RESERVED_SHOP_ALERT",
  "PRODUCT_RESERVATION_CONFIRMATION",
  "PRODUCT_RESERVATION_CANCELED",
  "PRODUCT_RESERVATION_REMINDER",
  "PRODUCT_RESERVATION_EXPIRED",
  "PRODUCT_RESERVATION_EXPIRED_SHOP",
  "CONTACT_ALERT",
  "WHATSAPP_DISCONNECTED",
  "MANUAL",
  "SUBSCRIPTION_PAYMENT_APPROVED",
  "SUBSCRIPTION_PAYMENT_FAILED",
  "SUBSCRIPTION_TRIAL_ENDING",
  "SUBSCRIPTION_CANCELED",
  "SUBSCRIPTION_RENEWED",
  "SUBSCRIPTION_RENEWAL_FAILED",
  "SUBSCRIPTION_TRIAL_ENDED",
  "DAILY_DIGEST",
  "CASE_DEADLINE_ALERT",
  "CASE_CONTRACT_SIGNATURE",
] as const;

export type NotificationType = (typeof NOTIFICATION_TYPES)[number];
export type NotificationChannelName = "EMAIL" | "WHATSAPP";

const LABELS: Record<NotificationType, string> = {
  AUTH_VERIFY_EMAIL: "Verificação de e-mail",
  AUTH_WELCOME: "Boas-vindas",
  AUTH_FORGOT_PASSWORD: "Redefinição de senha",
  AUTH_PASSWORD_CHANGED: "Senha alterada",
  AUTH_WELCOME_STAFF: "Boas-vindas da equipe",
  REFERRAL_APPLIED: "Indicação aplicada",
  REFERRAL_CONVERTED: "Indicação convertida",
  REFERRAL_REVOKED: "Indicação revogada",
  QUEUE_JOINED_SHOP_ALERT: "Entrada na fila — aviso ao salão",
  QUEUE_CAPACITY_ALERT: "Fila acima do limite — aviso ao salão",
  QUEUE_JOINED_CLIENT: "Entrada na fila — confirmação ao cliente",
  QUEUE_POSITION: "Atualização da posição na fila",
  QUEUE_CALLED: "Cliente chamado",
  QUEUE_CANCELED: "Cancelamento na fila",
  APPOINTMENT_CONFIRMATION: "Confirmação de agendamento",
  APPOINTMENT_RESCHEDULED: "Remarcação de agendamento",
  APPOINTMENT_REMINDER: "Lembrete de agendamento",
  APPOINTMENT_QUEUE_UPDATE: "Fila do agendamento",
  APPOINTMENT_CANCELED: "Cancelamento de agendamento (aviso ao cliente)",
  APPOINTMENT_CANCELED_OWNER: "Cancelamento de agendamento (aviso ao dono)",
  APPOINTMENT_COMPLETED: "Atendimento concluído",
  APPOINTMENT_URGENT_CANCELLED: "Cancelamento urgente (24h)",
  APPOINTMENT_URGENT_RESCHEDULED: "Reagendamento urgente (24h)",
  APPOINTMENT_LATE_ALERT: "Alerta de atraso (tolerância)",
  APPOINTMENT_LATE_FINAL: "Alerta de atraso (última chamada)",
  APPOINTMENT_LATE_CLOSE: "Alerta de atraso (fechamento)",
  REVIEW_REQUESTED: "Pedido de avaliação",
  NPS_SURVEY: "Pesquisa NPS",
  CRM_CAMPAIGN: "Campanha do CRM",
  FIADO_CHARGE: "Cobrança de fiado",
  PRODUCT_RESERVED_SHOP_ALERT: "Reserva de produto — aviso ao salão",
  PRODUCT_RESERVATION_CONFIRMATION: "Reserva de produto — confirmação ao cliente",
  PRODUCT_RESERVATION_CANCELED: "Reserva de produto — cancelamento ao cliente",
  PRODUCT_RESERVATION_REMINDER: "Reserva de produto — lembrete de retirada",
  PRODUCT_RESERVATION_EXPIRED: "Reserva de produto — vencimento ao cliente",
  PRODUCT_RESERVATION_EXPIRED_SHOP: "Reserva de produto — vencimento ao salão",
  CONTACT_ALERT: "Contato com a plataforma",
  WHATSAPP_DISCONNECTED: "WhatsApp desconectado",
  MANUAL: "Mensagem manual",
  SUBSCRIPTION_PAYMENT_APPROVED: "Pagamento confirmado",
  SUBSCRIPTION_PAYMENT_FAILED: "Falha na cobrança",
  SUBSCRIPTION_TRIAL_ENDING: "Período grátis terminando",
  SUBSCRIPTION_CANCELED: "Assinatura cancelada",
  SUBSCRIPTION_RENEWED: "Assinatura renovada",
  SUBSCRIPTION_RENEWAL_FAILED: "Falha na renovação",
  SUBSCRIPTION_TRIAL_ENDED: "Período grátis encerrado",
  DAILY_DIGEST: "Resumo diário",
  CASE_DEADLINE_ALERT: "Alerta de prazo (processo)",
  CASE_CONTRACT_SIGNATURE: "Contrato para assinar (processo)",
};

/**
 * Audiência das preferências configuráveis pelo dono.
 *
 * - `CLIENT`: a mensagem vai para o **cliente** (a agenda dele).
 * - `SHOP`: a mensagem vai para o **dono/salão** (a operação dele).
 *
 * Manter as audiências separadas é o que permite desligar "aviso ao cliente"
 * sem desligar "aviso ao dono" (e vice-versa). Sem essa separação, o cancelamento
 * do painel (aviso ao cliente) e o cancelamento público do cliente (aviso ao
 * dono) disputavam a MESMA chave `APPOINTMENT_CANCELED` — desligar um desligava
 * o outro.
 */
const OWNER_CONFIGURABLE_CLIENT = new Set<NotificationType>([
  "QUEUE_JOINED_CLIENT",
  "QUEUE_POSITION",
  "QUEUE_CALLED",
  "QUEUE_CANCELED",
  "APPOINTMENT_CONFIRMATION",
  "APPOINTMENT_RESCHEDULED",
  "APPOINTMENT_REMINDER",
  "APPOINTMENT_QUEUE_UPDATE",
  "APPOINTMENT_CANCELED",
  "NPS_SURVEY",
  "PRODUCT_RESERVATION_CONFIRMATION",
  "PRODUCT_RESERVATION_CANCELED",
  "PRODUCT_RESERVATION_REMINDER",
  "PRODUCT_RESERVATION_EXPIRED",
]);

const OWNER_CONFIGURABLE_SHOP = new Set<NotificationType>([
  "APPOINTMENT_CANCELED_OWNER",
]);

const OWNER_CONFIGURABLE = new Set<NotificationType>([
  ...OWNER_CONFIGURABLE_CLIENT,
  ...OWNER_CONFIGURABLE_SHOP,
]);

export type NotificationAudience = "CLIENT" | "SHOP";

/**
 * Audiência de um tipo de notificação configurável pelo dono.
 * `null` para tipos que não viram preferência (operacionais/internos).
 */
export function notificationAudience(type: string): NotificationAudience | null {
  if (OWNER_CONFIGURABLE_CLIENT.has(type as NotificationType)) return "CLIENT";
  if (OWNER_CONFIGURABLE_SHOP.has(type as NotificationType)) return "SHOP";
  return null;
}

export function isNotificationType(value: string): value is NotificationType {
  return (NOTIFICATION_TYPES as readonly string[]).includes(value);
}

export function listNotificationPreferences() {
  return NOTIFICATION_TYPES.filter((type) => OWNER_CONFIGURABLE.has(type)).map((type) => ({
    type,
    channel: "WHATSAPP" as const,
    label: LABELS[type],
    defaultEnabled: true,
  }));
}

export function notificationTypeLabel(type: string): string {
  return isNotificationType(type) ? LABELS[type] : type;
}

export function canOwnerConfigureNotification(type: string): boolean {
  return isNotificationType(type) && OWNER_CONFIGURABLE.has(type);
}
