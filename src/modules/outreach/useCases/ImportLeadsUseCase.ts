import { inject, injectable } from "tsyringe";
import type { IImportLeadRow, IImportLeadsInput, IImportLeadsResult } from "../dtos/IOutreachDTO";
import type { IOutreachLeadRepository } from "../repositories/IOutreachLeadRepository";
import { levelOf, mergeSignals, signalOf } from "../services/funnel";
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
    const rows: IImportLeadRow[] = [...(input.leads ?? []), ...(input.text ? parseLeadLines(input.text) : [])];

    const byPhone = new Map<string, { phone: string; name: string | null; signals: string[] }>();
    const origin = signalOf(input.source);
    let invalid = 0;
    for (const row of rows) {
      const phone = normalizeLeadPhone(row.phone);
      if (!phone) {
        invalid++;
        continue;
      }
      if (!byPhone.has(phone)) byPhone.set(phone, { phone, name: row.name?.trim() || null, signals: [origin, ...(row.signals ?? [])].sort() });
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

      // Quem já existia ganha os sinais novos; agrupa para gravar de uma vez.
      const changes = new Map<string, { phones: string[]; signals: string[] }>();
      for (const lead of existing) {
        const signals = mergeSignals(lead.signals ?? [], byPhone.get(lead.phone)?.signals ?? []);
        if (!signals) continue;
        const key = signals.join(",");
        const group = changes.get(key) ?? { phones: [], signals };
        group.phones.push(lead.phone);
        changes.set(key, group);
      }
      for (const { phones: same, signals } of changes.values()) {
        await this.leads.updateSignals?.(same, signals, levelOf(signals));
      }

      const toCreate = chunk
        .filter((phone) => !existingPhones.has(phone))
        .map((phone) => ({
          phone,
          category,
          name: byPhone.get(phone)!.name,
          source: input.source ?? null,
          signals: byPhone.get(phone)!.signals,
          score: levelOf(byPhone.get(phone)!.signals),
        }));

      imported += await this.leads.createMany(toCreate);
    }

    return { received: rows.length, imported, alreadyExisted, optedOutIgnored, invalid };
  }
}
