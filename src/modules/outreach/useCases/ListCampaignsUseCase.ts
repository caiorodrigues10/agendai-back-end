import type { OutreachScope } from "../services/outreachNumbers";
import { inject, injectable } from "tsyringe";
import type { IOutreachCampaign, IPaginated } from "../dtos/IOutreachDTO";
import type { IOutreachCampaignRepository } from "../repositories/IOutreachCampaignRepository";

@injectable()
export class ListCampaignsUseCase {
  constructor(
    @inject("OutreachCampaignRepository")
    private campaigns: IOutreachCampaignRepository
  ) {}

  async execute(page: number, limit: number, scope?: OutreachScope): Promise<IPaginated<IOutreachCampaign>> {
    return this.campaigns.list(page, limit, scope);
  }
}
