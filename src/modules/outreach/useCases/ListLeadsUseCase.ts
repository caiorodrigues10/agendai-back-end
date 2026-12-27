import type { OutreachScope } from "../services/outreachNumbers";
import { inject, injectable } from "tsyringe";
import type { IListLeadsQuery, IOutreachLead, IPaginated } from "../dtos/IOutreachDTO";
import type { IOutreachLeadRepository } from "../repositories/IOutreachLeadRepository";

@injectable()
export class ListLeadsUseCase {
  constructor(
    @inject("OutreachLeadRepository")
    private leads: IOutreachLeadRepository
  ) {}

  async execute(query: IListLeadsQuery, scope?: OutreachScope): Promise<IPaginated<IOutreachLead>> {
    return this.leads.list(query, scope);
  }
}
