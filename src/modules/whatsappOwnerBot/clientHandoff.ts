/**
 * O número da plataforma envia as confirmações aos clientes, e eles respondem
 * por ali. Quem não é dono nem equipe, mas é cliente de algum salão, segue para
 * o atendente de clientes (agendar, remarcar, cancelar).
 */
import { WhatsAppAiRepository } from "@/modules/whatsappAi/whatsappAiRepository";
import { WhatsAppAiService } from "@/modules/whatsappAi/whatsappAiService";
import { EvolutionWhatsAppAiMessenger } from "@/modules/whatsappAi/whatsappAiMessenger";
import { canonicalAiPhone } from "@/modules/whatsappAi/whatsappAiPhone";
import type { AiInboundMessage } from "@/modules/whatsappAi/whatsappAi.types";
import { getModuleLogger } from "@/shared/utils/logger";

const logger = getModuleLogger("owner-bot:client-handoff");

/** Motivos em que o atendente não pode responder por este salão. */
const UNAVAILABLE = new Set([
  "atendente de IA desativado no salão",
  "salão sem acesso ao atendente de IA",
]);

export const UNAVAILABLE_REPLY =
  "Oi! 👋 Por aqui ainda não consigo agendar para este estabelecimento. Fale direto com ele, por favor.";

type Deps = {
  isClient?: (phone: string) => Promise<boolean>;
  assistant?: Pick<WhatsAppAiService, "handleIncoming">;
  send?: (phone: string, text: string, instanceName?: string) => Promise<unknown>;
};

/** false = não é cliente; o robô do dono responde como antes. */
export async function handOffToClientAssistant(
  message: AiInboundMessage,
  deps: Deps = {}
): Promise<boolean> {
  const isClient =
    deps.isClient ??
    (async (phone: string) =>
      (await new WhatsAppAiRepository().resolveSalonsByPhone(canonicalAiPhone(phone))).length > 0);
  try {
    if (!(await isClient(message.phone))) return false;
  } catch (err) {
    logger.warn({ err }, "Não foi possível conferir se o número é de um cliente");
    return false;
  }
  const assistant = deps.assistant ?? new WhatsAppAiService();
  const outcome = await assistant.handleIncoming({ ...message, platformLine: true });
  if (outcome.status === "ignored" && UNAVAILABLE.has(outcome.reason)) {
    const messenger = new EvolutionWhatsAppAiMessenger();
    const send = deps.send ?? messenger.send.bind(messenger);
    await send(message.phone, UNAVAILABLE_REPLY, message.instanceName);
  }
  return true;
}
