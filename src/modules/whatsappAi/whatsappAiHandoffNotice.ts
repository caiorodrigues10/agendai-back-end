/**
 * Aviso ao dono de que um cliente está esperando uma pessoa.
 * Push para os aparelhos inscritos e WhatsApp para os números do assistente do
 * dono. Nunca derruba o atendimento: falhas só são registradas.
 */
import { claimOncePer } from "@/shared/services/humanPause";
import { getModuleLogger } from "@/shared/utils/logger";
import { sendPushToBarbershop } from "@/modules/notifications/services/pushNotificationService";
import { queueOwnerAlert } from "@/modules/whatsappOwnerBot/ownerAlertSender";

const logger = getModuleLogger("whatsapp-ai:handoff-notice");
const HOUR_MS = 60 * 60 * 1000;

export async function notifyAiHandoff(
  barbershopId: string,
  phone: string,
  conversationId: string,
  reason: "waiting" | "misunderstood" = "waiting"
): Promise<void> {
  // Um aviso por hora por conversa, no push e no WhatsApp. Sem Redis, avisa.
  const first = await claimOncePer(`handoff:${reason}:${conversationId}`, HOUR_MS / 1000).catch(
    () => true
  );
  if (!first) return;
  const title =
    reason === "waiting" ? "Cliente esperando atendimento" : "O bot não está entendendo um cliente";
  const next =
    reason === "waiting"
      ? 'Para o atendimento automático voltar, abra a conversa no painel e toque em "Devolver ao bot".'
      : "O bot continua respondendo. Se quiser assumir, é só responder pelo WhatsApp do estabelecimento.";
  const bucket = Math.floor(Date.now() / HOUR_MS);
  const results = await Promise.allSettled([
    sendPushToBarbershop(barbershopId, {
      title,
      body: `Telefone final ${phone.slice(-4)}. Toque para abrir as conversas.`,
      url: "/app/settings",
      tag: `ai-${reason}-${conversationId}`,
    }),
    queueOwnerAlert(barbershopId, {
      key: `ai-${reason}:${conversationId}:${bucket}`,
      message: `*${title}* (${phone}).\n\n${next}`,
      sourceId: conversationId,
    }),
  ]);
  if (results.some((result) => result.status === "rejected")) {
    logger.warn({ barbershopId, conversationId }, "Falha ao avisar o dono sobre a transferência");
  }
}
