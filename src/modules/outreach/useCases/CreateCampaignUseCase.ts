import { inject, injectable } from "tsyringe";
import { requireActiveCategory } from "../services/outreachSettings";
import type { ICreateCampaignDTO, IOutreachCampaign } from "../dtos/IOutreachDTO";
import type { IOutreachCampaignRepository } from "../repositories/IOutreachCampaignRepository";

@injectable()
export class CreateCampaignUseCase {
  constructor(
    @inject("OutreachCampaignRepository")
    private campaigns: IOutreachCampaignRepository
  ) {}

  async execute(createdById: string, dto: ICreateCampaignDTO): Promise<IOutreachCampaign> {
    return this.campaigns.create({
      name: dto.name,
      message: dto.message,
      imageUrl: dto.imageUrl ?? null,
      createdById,
      category: await requireActiveCategory(dto.category),
    });
  }
}
