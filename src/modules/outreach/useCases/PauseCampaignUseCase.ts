import { inject, injectable } from "tsyringe";
import { AppError } from "@/shared/errors/AppError";
import type { IOutreachCampaignDetail } from "../dtos/IOutreachDTO";
import type { IOutreachCampaignRepository } from "../repositories/IOutreachCampaignRepository";

@injectable()
export class PauseCampaignUseCase {
  constructor(
    @inject("OutreachCampaignRepository")
    private campaigns: IOutreachCampaignRepository
  ) {}

  async execute(campaignId: string, reason?: string): Promise<IOutreachCampaignDetail> {
    const paused = await this.campaigns.pause(campaignId, reason?.trim() || "Pausada manualmente");
    if (!paused) {
      throw new AppError("Só é possível pausar campanhas em andamento", 409, undefined, "OUTREACH_NOT_RUNNING");
    }
    const detail = await this.campaigns.findDetailById(campaignId);
    if (!detail) throw new AppError("Campanha não encontrada", 404);
    return detail;
  }
}
