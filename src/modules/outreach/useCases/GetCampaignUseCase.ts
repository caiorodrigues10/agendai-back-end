import { inject, injectable } from "tsyringe";
import { AppError } from "@/shared/errors/AppError";
import type { IOutreachCampaignDetail } from "../dtos/IOutreachDTO";
import type { IOutreachCampaignRepository } from "../repositories/IOutreachCampaignRepository";

@injectable()
export class GetCampaignUseCase {
  constructor(
    @inject("OutreachCampaignRepository")
    private campaigns: IOutreachCampaignRepository
  ) {}

  async execute(campaignId: string): Promise<IOutreachCampaignDetail> {
    const campaign = await this.campaigns.findDetailById(campaignId);
    if (!campaign) throw new AppError("Campanha não encontrada", 404);
    return campaign;
  }
}
