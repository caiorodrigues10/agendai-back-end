/**
 * Mensagens RECEBIDAS na instância de divulgação.
 *
 *   1. Descadastro: "SAIR", "PARAR", "não quero"... bloqueia o lead na hora e
 *      cancela os envios pendentes dele (obrigação legal/LGPD e a melhor defesa
 *      contra denúncias, que são o que banem o número).
 *   2. Resposta de interesse: marca REPLIED, para de receber disparos e deixa o
 *      lead para atendimento humano.
 *
 * Não responde com IA e não confirma o descadastro. Só envia (uma vez) o link
 * do site a quem demonstrar interesse.
 */
import { inject, injectable } from "tsyringe";
import { getModuleLogger } from "@/shared/utils/logger";
import type { IOutreachWhatsAppProvider } from "@/shared/container/providers/OutreachWhatsAppProvider/IOutreachWhatsAppProvider";
import type { IOutreachInboundMessage, OutreachInboundResult } from "../dtos/IOutreachDTO";
import type { IOutreachLeadRepository } from "../repositories/IOutreachLeadRepository";
import { getOutreachConfig } from "../services/outreachConfig";
import { hasOwnNumber, isOutreachInstance } from "../services/outreachNumbers";
import { recordAttempt } from "../services/attemptLog";
import { getOutreachSettings, recordInbound } from "../services/outreachSettings";
import { SITE_URL, buildOutreachMessage, isInterestText, isOptOutText, phoneVariants } from "../services/outreachText";

const logger = getModuleLogger("outreach:inbound");

export const followUpMessage = () =>
  `Que bom! 😊 Olha mais um pouco do AgendaJá. O primeiro mês é grátis, depois é só R$ 15 por mês:\n${SITE_URL}`;

@injectable()
export class HandleOutreachInboundUseCase {
  constructor(
    @inject("OutreachLeadRepository")
    private leads: IOutreachLeadRepository,
    @inject("OutreachWhatsAppProvider")
    private whatsapp: IOutreachWhatsAppProvider
  ) {}

  async execute(message: IOutreachInboundMessage): Promise<OutreachInboundResult> {
    const cfg = getOutreachConfig();
    if (!cfg.instanceName || !(await isOutreachInstance(message.instanceName))) {
      return { action: "ignored", reason: "instância não é a de divulgação" };
    }

    await recordInbound();
    const optOut = isOptOutText(message.text);
    const lead = await this.leads.findByAnyPhone(phoneVariants(message.phone));

    if (!lead) {
      if (!optOut) return { action: "ignored", reason: "número não é lead de divulgação" };
      // Quem pede para sair e ainda não está na base entra já bloqueado,
      // para uma importação futura não reativar o número.
      await this.leads.createOptedOut(message.phone, "inbound-opt-out");
      return { action: "opted_out_unknown" };
    }

    if (optOut) {
      await this.leads.optOut(lead.id);
      logger.info({ leadId: lead.id }, "Lead de divulgação descadastrado");
      return { action: "opted_out" };
    }

    if (lead.status !== "OPTED_OUT" && lead.status !== "REPLIED") {
      await this.leads.markReplied(lead.id);
    }
    const contacted = lead.status === "SENT" || lead.status === "REPLIED";
    if (!message.noFollowUp && contacted && isInterestText(message.text, "")) await this.sendFollowUp(lead.id, lead.phone, lead.category ?? "global", message.instanceName);
    return { action: "replied" };
  }

  private async sendFollowUp(leadId: string, phone: string, category: string, receivedOn: string): Promise<void> {
    try {
      if (await this.whatsapp.isOutboundPaused()) {
        await recordAttempt({ kind: "followUp", category, phone, error: "Não enviada: os envios estão pausados na plataforma" });
        return;
      }
      if (!(await this.whatsapp.claimFollowUp?.(leadId))) return;
      const custom = (await getOutreachSettings(category)).followUpMessage;
      const text = custom ? buildOutreachMessage(custom, {}) : followUpMessage();
      // Responde pelo mesmo número em que a pessoa escreveu.
      const via = receivedOn !== getOutreachConfig().instanceName || (await hasOwnNumber(category)) ? receivedOn : undefined;
      const outcome = await this.whatsapp.sendMessage({ phone, text, followUp: true, category, ...(via ? { instanceName: via } : {}) });
      await recordAttempt({
        kind: "followUp", category, phone,
        providerId: outcome.ok ? outcome.providerId : null,
        error: outcome.ok ? null : outcome.error,
      });
      if (!outcome.ok) await this.whatsapp.releaseFollowUp?.(leadId);
      else if (via) await this.whatsapp.sendExtraImages?.(phone, category, via);
      else await this.whatsapp.sendExtraImages?.(phone, category);
    } catch (err) {
      logger.warn({ err }, "Falha ao responder o lead interessado");
      await recordAttempt({ kind: "followUp", category, phone, error: err instanceof Error ? err.message : String(err) });
    }
  }
}
