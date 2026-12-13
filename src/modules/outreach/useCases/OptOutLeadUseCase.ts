import { inject, injectable } from "tsyringe";
import { AppError } from "@/shared/errors/AppError";
import type { IOutreachLead } from "../dtos/IOutreachDTO";
import type { IOutreachLeadRepository } from "../repositories/IOutreachLeadRepository";

/** Descadastro manual feito pelo admin (o automático é o HandleOutreachInboundUseCase). */
@injectable()
export class OptOutLeadUseCase {
  constructor(
    @inject("OutreachLeadRepository")
    private leads: IOutreachLeadRepository
  ) {}

  async execute(leadId: string): Promise<IOutreachLead> {
    const lead = await this.leads.findById(leadId);
    if (!lead) throw new AppError("Lead não encontrado", 404);

    await this.leads.optOut(leadId);

    const updated = await this.leads.findById(leadId);
    if (!updated) throw new AppError("Lead não encontrado", 404);
    return updated;
  }
}
