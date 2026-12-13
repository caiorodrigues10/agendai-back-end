import { randomUUID } from "node:crypto";
import type {
  IListLeadsQuery,
  IOutreachLead,
  IPaginated,
  OutreachLeadStatus,
} from "../../../dtos/IOutreachDTO";
import type {
  INewOutreachLead,
  IOutreachLeadRepository,
} from "../../../repositories/IOutreachLeadRepository";
import type { MockOutreachCampaignRepository } from "./MockOutreachCampaignRepository";

/** Mock em memória: preserva o contrato do repositório real (LSP). */
export class MockOutreachLeadRepository implements IOutreachLeadRepository {
  leads: IOutreachLead[] = [];

  private campaignRepo?: MockOutreachCampaignRepository;

  /** Liga o repo de campanhas para o optOut pular os envios pendentes, como o repositório real. */
  attach(campaignRepo: MockOutreachCampaignRepository): this {
    this.campaignRepo = campaignRepo;
    return this;
  }

  /** Helper de teste. */
  seed(partial: Partial<IOutreachLead> & { phone: string }): IOutreachLead {
    const now = new Date();
    const lead: IOutreachLead = {
      id: randomUUID(),
      name: null,
      source: null,
      notes: null,
      status: "NEW",
      optedOutAt: null,
      lastContactedAt: null,
      repliedAt: null,
      createdAt: now,
      updatedAt: now,
      ...partial,
    };
    this.leads.push(lead);
    return lead;
  }

  async findById(id: string) {
    return this.leads.find((lead) => lead.id === id) ?? null;
  }

  async findByAnyPhone(phones: string[]) {
    return this.leads.find((lead) => phones.includes(lead.phone)) ?? null;
  }

  async findStatusesByPhones(phones: string[]) {
    return this.leads
      .filter((lead) => phones.includes(lead.phone))
      .map((lead) => ({ phone: lead.phone, status: lead.status }));
  }

  async createMany(leads: INewOutreachLead[]) {
    let created = 0;
    for (const lead of leads) {
      if (this.leads.some((existing) => existing.phone === lead.phone)) continue;
      this.seed(lead);
      created++;
    }
    return created;
  }

  async createOptedOut(phone: string, source: string) {
    if (this.leads.some((lead) => lead.phone === phone)) return;
    this.seed({ phone, source, status: "OPTED_OUT", optedOutAt: new Date() });
  }

  async list(query: IListLeadsQuery): Promise<IPaginated<IOutreachLead>> {
    const filtered = this.leads.filter((lead) => !query.status || lead.status === query.status);
    const start = (query.page - 1) * query.limit;
    return {
      data: filtered.slice(start, start + query.limit),
      meta: { page: query.page, limit: query.limit, total: filtered.length },
    };
  }

  async findEligibleIds(params: { leadIds?: string[]; limit: number }) {
    return this.leads
      .filter((lead) => lead.status === "NEW" && (!params.leadIds || params.leadIds.includes(lead.id)))
      .slice(0, params.limit)
      .map((lead) => lead.id);
  }

  async countByStatus() {
    const result: Partial<Record<OutreachLeadStatus, number>> = {};
    for (const lead of this.leads) result[lead.status] = (result[lead.status] ?? 0) + 1;
    return result;
  }

  async optOut(leadId: string) {
    const lead = this.leads.find((item) => item.id === leadId);
    if (lead) {
      lead.status = "OPTED_OUT";
      lead.optedOutAt = new Date();
    }
    this.campaignRepo?.skipPendingForLead(leadId, "Lead pediu para não receber mensagens");
  }

  async markReplied(leadId: string) {
    const lead = this.leads.find((item) => item.id === leadId);
    if (lead) {
      lead.status = "REPLIED";
      lead.repliedAt = new Date();
    }
  }
}
