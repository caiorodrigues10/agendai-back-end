import { inject, injectable } from "tsyringe";
import { AppError } from "@/shared/errors/AppError";
import { requireActiveCategory } from "../services/outreachSettings";
import { enqueueOutreachCampaign } from "@/shared/infra/queue/outreachQueue";
import type { IOutreachCampaignDetail } from "../dtos/IOutreachDTO";
import type { IOutreachCampaignRepository } from "../repositories/IOutreachCampaignRepository";

@injectable()
export class ResumeCampaignUseCase {
  constructor(
    @inject("OutreachCampaignRepository")
    private campaigns: IOutreachCampaignRepository
  ) {}

  async execute(campaignId: string): Promise<IOutreachCampaignDetail> {
    const campaign = await this.campaigns.findById(campaignId);
    if (!campaign) throw new AppError("Campanha não encontrada", 404);
    if (campaign.status === "PAUSED" || (campaign.status === "CANCELED" && campaign.startedAt)) {
      await requireActiveCategory(campaign.category ?? "global");
    }
    const resumed =
      campaign.status === "CANCELED"
        ? await this.campaigns.resumeCanceled(campaignId)
        : await this.campaigns.resume(campaignId);
    if (!resumed) {
      throw new AppError(
        "Só é possível continuar campanhas pausadas ou canceladas",
        409,
        undefined,
        "OUTREACH_NOT_PAUSED"
      );
    }
    await this.campaigns.refreshCounts(campaignId);

    const detail = await this.campaigns.findDetailById(campaignId);
    if (!detail) throw new AppError("Campanha não encontrada", 404);
    if (detail.status === "RUNNING") await enqueueOutreachCampaign(campaignId, 5_000);
    return detail;
  }
}
