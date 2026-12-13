import { inject, injectable } from "tsyringe";
import { AppError } from "@/shared/errors/AppError";
import type {
  IListRecipientsQuery,
  IOutreachRecipientWithLead,
  IPaginated,
} from "../dtos/IOutreachDTO";
import type { IOutreachCampaignRepository } from "../repositories/IOutreachCampaignRepository";

@injectable()
export class ListRecipientsUseCase {
  constructor(
    @inject("OutreachCampaignRepository")
    private campaigns: IOutreachCampaignRepository
  ) {}

  async execute(
    campaignId: string,
    query: IListRecipientsQuery
  ): Promise<IPaginated<IOutreachRecipientWithLead>> {
    const campaign = await this.campaigns.findById(campaignId);
    if (!campaign) throw new AppError("Campanha não encontrada", 404);
    return this.campaigns.listRecipients(campaignId, query);
  }
}
