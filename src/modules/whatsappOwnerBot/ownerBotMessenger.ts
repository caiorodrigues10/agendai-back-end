import { sendWhatsAppMessageDetailed } from "@/shared/services/evolutionApiService";
import { getPlatformWhatsAppSettings } from "@/shared/services/platformWhatsAppSettings";
import { getModuleLogger } from "@/shared/utils/logger";
import { instanceForPhone } from "@/shared/services/platformNumbers";
import { BOT_MARK, salonScope } from "./salonBot";
import { ownerBotSafeLogError } from "./ownerBotPrivacy";

/**
 * Envio das respostas do assistente.
 *
 * As respostas ao dono SEMPRE saem pela instância da PLATAFORMA
 * (`EVOLUTION_INSTANCE_NAME`) — nunca pela instância da loja (`shop-*`).
 * Assim o dono conversa com o número da plataforma, e não com o WhatsApp
 * da própria barbearia.
 */

const logger = getModuleLogger("owner-bot:messenger");

export interface OwnerBotMessenger {
  send(phone: string, text: string, retryReply?: boolean): Promise<boolean>;
}

export class EvolutionOwnerBotMessenger implements OwnerBotMessenger {
  async send(phone: string, text: string, retryReply = false): Promise<boolean> {
    const settings = await getPlatformWhatsAppSettings();
    if (!settings.ownerBotGloballyEnabled || settings.outboundPaused) return false;
    const salon = salonScope.getStore();
    const instanceName = salon ? salon.instanceName : await instanceForPhone(phone);
    const result = await sendWhatsAppMessageDetailed(
      phone,
      salon ? BOT_MARK + text : text,
      salon ? { instanceName } : { platform: true, instanceName }
    );
    if (!result.ok) {
      if (retryReply && !salon) {
        const { enqueueBotReplyRetry } = await import("@/shared/infra/queue/whatsappQueue");
        await enqueueBotReplyRetry({
          botReply: "owner",
          phone,
          message: text,
          platform: true,
          instanceName,
        }).catch((err) =>
          logger.error(
            { err: ownerBotSafeLogError(err) },
            "Falha ao agendar reenvio da resposta do assistente"
          )
        );
      }
      logger.warn(
        { errorCode: result.errorCode, httpStatus: result.httpStatus },
        "Falha ao enviar resposta do assistente"
      );
    }
    return result.ok;
  }
}
