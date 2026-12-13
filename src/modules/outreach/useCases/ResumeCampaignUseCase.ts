import { inject, injectable } from "tsyringe";
import { AppError } from "@/shared/errors/AppError";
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
    const resumed = await this.campaigns.resume(campaignId);
    if (!resumed) {
      throw new AppError("Só é possível retomar campanhas pausadas", 409, undefined, "OUTREACH_NOT_PAUSED");
    }
    await enqueueOutreachCampaign(campaignId, 5_000);

    const detail = await this.campaigns.findDetailById(campaignId);
    if (!detail) throw new AppError("Campanha não encontrada", 404);
    return detail;
  }
}
