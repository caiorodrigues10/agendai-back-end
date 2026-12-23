/**
 * Mensagens RECEBIDAS na instância de divulgação.
 *
 *   1. Descadastro: "SAIR", "PARAR", "não quero"... bloqueia o lead na hora e
 *      cancela os envios pendentes dele (obrigação legal/LGPD e a melhor defesa
 *      contra denúncias, que são o que banem o número).
 *   2. Resposta de interesse: marca REPLIED, para de receber disparos e deixa o
 *      lead para atendimento humano.
 *
 * Não responde com IA. Além da confirmação do descadastro, só envia (uma vez)
 * as demais imagens a quem demonstrar interesse.
 */
import { inject, injectable } from "tsyringe";
import { getModuleLogger } from "@/shared/utils/logger";
import type { IOutreachWhatsAppProvider } from "@/shared/container/providers/OutreachWhatsAppProvider/IOutreachWhatsAppProvider";
import type { IOutreachInboundMessage, OutreachInboundResult } from "../dtos/IOutreachDTO";
import type { IOutreachLeadRepository } from "../repositories/IOutreachLeadRepository";
import { getOutreachConfig } from "../services/outreachConfig";
import { isInterestText, isOptOutText, phoneVariants } from "../services/outreachText";

const logger = getModuleLogger("outreach:inbound");

export const FOLLOW_UP_MESSAGE =
  "Que bom! 😊 Olha mais um pouco do AgendaJá. O primeiro mês é grátis, depois é só R$ 15 por mês:\nhttps://agendai-pcts.onrender.com";

export const OPT_OUT_CONFIRMATION =
  "Tudo certo! Você não receberá mais mensagens nossas. Se mudar de ideia, é só chamar por aqui.";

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
    if (!cfg.instanceName || message.instanceName !== cfg.instanceName) {
      return { action: "ignored", reason: "instância não é a de divulgação" };
    }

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
      const alreadyOptedOut = lead.status === "OPTED_OUT";
      await this.leads.optOut(lead.id);
      if (!alreadyOptedOut) {
        try {
          await this.whatsapp.sendMessage({ phone: lead.phone, text: OPT_OUT_CONFIRMATION });
        } catch (err) {
          logger.warn({ err }, "Falha ao confirmar descadastro");
        }
      }
      logger.info({ leadId: lead.id }, "Lead de divulgação descadastrado");
      return { action: "opted_out" };
    }

    if (lead.status !== "OPTED_OUT" && lead.status !== "REPLIED") {
      await this.leads.markReplied(lead.id);
    }
    const contacted = lead.status === "SENT" || lead.status === "REPLIED";
    if (contacted && isInterestText(message.text)) await this.sendFollowUp(lead.id, lead.phone);
    return { action: "replied" };
  }

  private async sendFollowUp(leadId: string, phone: string): Promise<void> {
    try {
      if ((await this.whatsapp.isOutboundPaused()) || !(await this.whatsapp.claimFollowUp?.(leadId))) return;
      const outcome = await this.whatsapp.sendMessage({ phone, text: FOLLOW_UP_MESSAGE, followUp: true });
      if (!outcome.ok) await this.whatsapp.releaseFollowUp?.(leadId);
    } catch (err) {
      logger.warn({ err }, "Falha ao enviar as imagens ao lead interessado");
    }
  }
}
