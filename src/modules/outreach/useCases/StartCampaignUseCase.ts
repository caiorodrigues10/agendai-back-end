import { inject, injectable } from "tsyringe";
import { AppError } from "@/shared/errors/AppError";
import { requireActiveCategory } from "../services/outreachSettings";
import { getModuleLogger } from "@/shared/utils/logger";
import { enqueueOutreachCampaign } from "@/shared/infra/queue/outreachQueue";
import type { IOutreachWhatsAppProvider } from "@/shared/container/providers/OutreachWhatsAppProvider/IOutreachWhatsAppProvider";
import type { IOutreachCampaignDetail, IStartCampaignDTO } from "../dtos/IOutreachDTO";
import type { IOutreachCampaignRepository } from "../repositories/IOutreachCampaignRepository";
import type { IOutreachLeadRepository } from "../repositories/IOutreachLeadRepository";

const logger = getModuleLogger("outreach:start");
const MAX_RECIPIENTS = 5_000;

/** Congela a lista de destinatários (leads NEW) e liga o relógio da campanha. */
@injectable()
export class StartCampaignUseCase {
  constructor(
    @inject("OutreachCampaignRepository")
    private campaigns: IOutreachCampaignRepository,
    @inject("OutreachLeadRepository")
    private leads: IOutreachLeadRepository,
    @inject("OutreachWhatsAppProvider")
    private whatsapp: IOutreachWhatsAppProvider
  ) {}

  async execute(campaignId: string, dto: IStartCampaignDTO): Promise<IOutreachCampaignDetail> {
    const campaign = await this.campaigns.findById(campaignId);
    if (!campaign) throw new AppError("Campanha não encontrada", 404);
    if (campaign.status !== "DRAFT") {
      throw new AppError("Só é possível iniciar campanhas em rascunho", 409, undefined, "OUTREACH_NOT_DRAFT");
    }

    await requireActiveCategory(campaign.category ?? "global");
    const instance = await this.whatsapp.getInstanceStatus();
    if (!instance.configured) {
      throw new AppError(
        "Instância de divulgação não configurada",
        503,
        undefined,
        "OUTREACH_INSTANCE_NOT_CONFIGURED"
      );
    }
    if (instance.state !== "open") {
      throw new AppError(
        "Conecte a instância de divulgação (QR code) antes de iniciar a campanha",
        409,
        undefined,
        "OUTREACH_INSTANCE_NOT_CONNECTED"
      );
    }

    const leadIds = await this.leads.findEligibleIds({
      ...(dto.leadIds ? { leadIds: dto.leadIds } : {}),
      limit: dto.limit ?? MAX_RECIPIENTS,
      category: campaign.category ?? "global",
    });
    if (leadIds.length === 0) {
      throw new AppError(
        "Nenhum contato novo no nível escolhido no funil para esta campanha",
        409,
        undefined,
        "OUTREACH_NO_LEADS"
      );
    }

    await this.campaigns.addRecipients(campaignId, leadIds);

    const started = await this.campaigns.start(campaignId, leadIds.length);
    if (!started) throw new AppError("A campanha mudou de estado — tente de novo", 409);

    await enqueueOutreachCampaign(campaignId, 5_000);
    logger.info({ campaignId, recipients: leadIds.length }, "Campanha de divulgação iniciada");

    const detail = await this.campaigns.findDetailById(campaignId);
    if (!detail) throw new AppError("Campanha não encontrada", 404);
    return detail;
  }
}
