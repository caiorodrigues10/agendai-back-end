import { categoryWhere } from "../../services/outreachScope";
import type { OutreachScope } from "../../services/outreachNumbers";
import { Prisma } from "@/libs/prismaClient";
import { prisma } from "@/libs/prismaClient";
import type {
  IListLeadsQuery,
  IOutreachLead,
  IPaginated,
  OutreachLeadStatus,
} from "../../dtos/IOutreachDTO";
import type {
  INewOutreachLead,
  IOutreachLeadRepository,
} from "../../repositories/IOutreachLeadRepository";

export class OutreachLeadRepository implements IOutreachLeadRepository {
  async findById(id: string): Promise<IOutreachLead | null> {
    return prisma.outreachLead.findUnique({ where: { id } });
  }

  async findByAnyPhone(phones: string[]): Promise<IOutreachLead | null> {
    return prisma.outreachLead.findFirst({ where: { phone: { in: phones } } });
  }

  async findStatusesByPhones(
    phones: string[]
  ): Promise<Array<{ phone: string; status: OutreachLeadStatus }>> {
    return prisma.outreachLead.findMany({
      where: { phone: { in: phones } },
      select: { phone: true, status: true },
    });
  }

  async createMany(leads: INewOutreachLead[]): Promise<number> {
    if (leads.length === 0) return 0;
    const result = await prisma.outreachLead.createMany({ data: leads, skipDuplicates: true });
    return result.count;
  }

  async createOptedOut(phone: string, source: string): Promise<void> {
    await prisma.outreachLead.upsert({
      where: { phone },
      create: { phone, source, status: "OPTED_OUT", optedOutAt: new Date() },
      update: {},
    });
  }

  async list(query: IListLeadsQuery, scope?: OutreachScope): Promise<IPaginated<IOutreachLead>> {
    const digits = query.search?.replace(/\D/g, "");
    const where: Prisma.OutreachLeadWhereInput = {
      ...categoryWhere(scope),
      ...(query.status ? { status: query.status } : {}),
      ...(query.search
        ? {
            OR: [
              { name: { contains: query.search, mode: "insensitive" } },
              ...(digits ? [{ phone: { contains: digits } }] : []),
            ],
          }
        : {}),
    };
    const [data, total] = await Promise.all([
      prisma.outreachLead.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      prisma.outreachLead.count({ where }),
    ]);
    return { data, meta: { page: query.page, limit: query.limit, total } };
  }

  async findEligibleIds(params: { leadIds?: string[]; limit: number; category?: string; excludeCampaignId?: string }): Promise<string[]> {
    const rows = await prisma.outreachLead.findMany({
      where: { status: "NEW", category: params.category ?? "global", ...(params.leadIds ? { id: { in: params.leadIds } } : {}), ...(params.excludeCampaignId ? { recipients: { none: { campaignId: params.excludeCampaignId } } } : {}) },
      orderBy: { createdAt: "asc" },
      take: params.limit,
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  async countByStatus(scope?: OutreachScope): Promise<Partial<Record<OutreachLeadStatus, number>>> {
    const grouped = await prisma.outreachLead.groupBy({ by: ["status"], where: categoryWhere(scope), _count: { _all: true } });
    return Object.fromEntries(grouped.map((row) => [row.status, row._count._all]));
  }

  async optOut(leadId: string): Promise<void> {
    await prisma.$transaction(async (tx) => {
      await tx.outreachLead.update({
        where: { id: leadId },
        data: { status: "OPTED_OUT", optedOutAt: new Date() },
      });
      await tx.outreachCampaignRecipient.updateMany({
        where: { leadId, status: "PENDING" },
        data: { status: "SKIPPED", error: "Lead pediu para não receber mensagens" },
      });
    });
  }

  async markReplied(leadId: string): Promise<void> {
    await prisma.outreachLead.update({
      where: { id: leadId },
      data: { status: "REPLIED", repliedAt: new Date() },
    });
  }
}
