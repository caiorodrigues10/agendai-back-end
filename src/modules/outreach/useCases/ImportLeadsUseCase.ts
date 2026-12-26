import { inject, injectable } from "tsyringe";
import type { IImportLeadsInput, IImportLeadsResult } from "../dtos/IOutreachDTO";
import type { IOutreachLeadRepository } from "../repositories/IOutreachLeadRepository";
import { getActiveCategory } from "../services/outreachSettings";
import { normalizeLeadPhone, parseLeadLines } from "../services/outreachText";

const CHUNK = 500;

@injectable()
export class ImportLeadsUseCase {
  constructor(
    @inject("OutreachLeadRepository")
    private leads: IOutreachLeadRepository
  ) {}

  async execute(input: IImportLeadsInput): Promise<IImportLeadsResult> {
    const rows = [...(input.leads ?? []), ...(input.text ? parseLeadLines(input.text) : [])];

    const byPhone = new Map<string, { phone: string; name: string | null }>();
    let invalid = 0;
    for (const row of rows) {
      const phone = normalizeLeadPhone(row.phone);
      if (!phone) {
        invalid++;
        continue;
      }
      if (!byPhone.has(phone)) byPhone.set(phone, { phone, name: row.name?.trim() || null });
    }

    const phones = Array.from(byPhone.keys());
    const category = input.category ?? (await getActiveCategory());
    let imported = 0;
    let alreadyExisted = 0;
    let optedOutIgnored = 0;

    for (let i = 0; i < phones.length; i += CHUNK) {
      const chunk = phones.slice(i, i + CHUNK);
      const existing = await this.leads.findStatusesByPhones(chunk);
      const existingPhones = new Set(existing.map((lead) => lead.phone));

      for (const lead of existing) {
        if (lead.status === "OPTED_OUT") optedOutIgnored++;
        else alreadyExisted++;
      }

      const toCreate = chunk
        .filter((phone) => !existingPhones.has(phone))
        .map((phone) => ({
          phone,
          category,
          name: byPhone.get(phone)!.name,
          source: input.source ?? null,
        }));

      imported += await this.leads.createMany(toCreate);
    }

    return { received: rows.length, imported, alreadyExisted, optedOutIgnored, invalid };
  }
}
