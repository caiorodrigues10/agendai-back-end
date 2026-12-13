import { inject, injectable } from "tsyringe";
import { AppError } from "@/shared/errors/AppError";
import { removeOutreachCampaignJob } from "@/shared/infra/queue/outreachQueue";
import type { IOutreachCampaignDetail } from "../dtos/IOutreachDTO";
import type { IOutreachCampaignRepository } from "../repositories/IOutreachCampaignRepository";

@injectable()
export class CancelCampaignUseCase {
  constructor(
    @inject("OutreachCampaignRepository")
    private campaigns: IOutreachCampaignRepository
  ) {}

  async execute(campaignId: string): Promise<IOutreachCampaignDetail> {
    const campaign = await this.campaigns.findById(campaignId);
    if (!campaign) throw new AppError("Campanha não encontrada", 404);

    const canceled = await this.campaigns.cancel(campaignId);
    if (!canceled) {
      throw new AppError("Campanha já encerrada", 409, undefined, "OUTREACH_ALREADY_FINISHED");
    }

    await removeOutreachCampaignJob(campaignId);
    await this.campaigns.refreshCounts(campaignId);

    const detail = await this.campaigns.findDetailById(campaignId);
    if (!detail) throw new AppError("Campanha não encontrada", 404);
    return detail;
  }
}
