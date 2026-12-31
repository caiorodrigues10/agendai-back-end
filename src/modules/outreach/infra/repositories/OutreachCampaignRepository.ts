import { getMinLevel } from "../../services/funnel";
import { categoryWhere } from "../../services/outreachScope";
import type { OutreachScope } from "../../services/outreachNumbers";
import { prisma } from "@/libs/prismaClient";
import { getOutreachConfig, startOfLocalDay } from "../../services/outreachConfig";
import type {
  IListRecipientsQuery,
  IOutreachCampaign,
  IOutreachCampaignDetail,
  IOutreachRecipientWithLead,
  IPaginated,
  OutreachRecipientStatus,
} from "../../dtos/IOutreachDTO";
import type {
  ICreateCampaignData,
  IOutreachCampaignRepository,
} from "../../repositories/IOutreachCampaignRepository";

const LEAD_SELECT = {
  id: true,
  phone: true,
  name: true,
  status: true,
  lastContactedAt: true,
} as const;

export class OutreachCampaignRepository implements IOutreachCampaignRepository {
  async create(data: ICreateCampaignData): Promise<IOutreachCampaign> {
    return prisma.outreachCampaign.create({ data });
  }

  async findById(id: string): Promise<IOutreachCampaign | null> {
    return prisma.outreachCampaign.findUnique({ where: { id } });
  }

  async findDetailById(id: string): Promise<IOutreachCampaignDetail | null> {
    const campaign = await prisma.outreachCampaign.findUnique({ where: { id } });
    if (!campaign) return null;
    const grouped = await prisma.outreachCampaignRecipient.groupBy({
      by: ["status"],
      where: { campaignId: id },
      _count: { _all: true },
    });
    return {
      ...campaign,
      progress: Object.fromEntries(grouped.map((row) => [row.status, row._count._all])),
    };
  }

  async list(page: number, limit: number, scope?: OutreachScope): Promise<IPaginated<IOutreachCampaign>> {
    const where = categoryWhere(scope);
    const [data, total] = await Promise.all([
      prisma.outreachCampaign.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.outreachCampaign.count({ where }),
    ]);
    const meta = { page, limit, total };
    if (!data.length) return { data, meta };
    const campaignId = { in: data.map((c) => c.id) };
    const since = startOfLocalDay(new Date(), getOutreachConfig());
    const [totals, today] = await Promise.all([
      prisma.outreachCampaignRecipient.groupBy({
        by: ["campaignId", "status"],
        where: { campaignId },
        _count: { _all: true },
        _max: { sentAt: true },
      }),
      prisma.outreachCampaignRecipient.groupBy({
        by: ["campaignId"],
        where: { campaignId, status: "SENT", sentAt: { gte: since } },
        _count: { _all: true },
      }),
    ]);
    return {
      meta,
      data: data.map((campaign) => {
        const rows = totals.filter((r) => r.campaignId === campaign.id);
        const count = (status: OutreachRecipientStatus) => rows.find((r) => r.status === status)?._count._all ?? 0;
        return {
          ...campaign,
          recipientCount: rows.reduce((sum, r) => sum + r._count._all, 0),
          sentCount: count("SENT"),
          pendingCount: count("PENDING"),
          sendingCount: count("SENDING"),
          failedCount: count("FAILED"),
          skippedCount: count("SKIPPED"),
          sentToday: today.find((r) => r.campaignId === campaign.id)?._count._all ?? 0,
          lastSentAt: rows.find((r) => r.status === "SENT")?._max.sentAt ?? null,
        };
      }),
    };
  }

  async listRecipients(
    campaignId: string,
    query: IListRecipientsQuery
  ): Promise<IPaginated<IOutreachRecipientWithLead>> {
    const where = { campaignId, ...(query.status ? { status: query.status } : {}) };
    const [data, total] = await Promise.all([
      prisma.outreachCampaignRecipient.findMany({
        where,
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        include: { lead: { select: LEAD_SELECT } },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      prisma.outreachCampaignRecipient.count({ where }),
    ]);
    return { data, meta: { page: query.page, limit: query.limit, total } };
  }

  async countRunning(): Promise<number> {
    return prisma.outreachCampaign.count({ where: { status: "RUNNING" } });
  }

  // ─── Transições de estado ──────────────────────────────────────────────────

  async start(campaignId: string, recipientCount: number): Promise<boolean> {
    const result = await prisma.outreachCampaign.updateMany({
      where: { id: campaignId, status: "DRAFT" },
      data: { status: "RUNNING", startedAt: new Date(), recipientCount, pauseReason: null },
    });
    return result.count === 1;
  }

  async pause(campaignId: string, reason: string): Promise<boolean> {
    const result = await prisma.outreachCampaign.updateMany({
      where: { id: campaignId, status: "RUNNING" },
      data: { status: "PAUSED", pauseReason: reason },
    });
    return result.count === 1;
  }

  async resume(campaignId: string): Promise<boolean> {
    const result = await prisma.outreachCampaign.updateMany({
      where: { id: campaignId, status: "PAUSED" },
      data: { status: "RUNNING", pauseReason: null },
    });
    return result.count === 1;
  }

  async resumeCanceled(campaignId: string): Promise<boolean> {
    return prisma.$transaction(async (tx) => {
      const campaign = await tx.outreachCampaign.findUnique({
        where: { id: campaignId },
        select: { status: true, startedAt: true },
      });
      if (campaign?.status !== "CANCELED") return false;
      const result = await tx.outreachCampaign.updateMany({
        where: { id: campaignId, status: "CANCELED" },
        data: {
          status: campaign.startedAt ? "RUNNING" : "DRAFT",
          finishedAt: null,
          pauseReason: null,
        },
      });
      if (result.count !== 1) return false;
      await tx.outreachCampaignRecipient.updateMany({
        where: { campaignId, status: "SKIPPED", error: "Campanha cancelada" },
        data: { status: "PENDING", error: null },
      });
      return true;
    });
  }

  async complete(campaignId: string): Promise<boolean> {
    const result = await prisma.outreachCampaign.updateMany({
      where: { id: campaignId, status: "RUNNING" },
      data: { status: "COMPLETED", finishedAt: new Date(), pauseReason: null },
    });
    return result.count === 1;
  }

  async cancel(campaignId: string): Promise<boolean> {
    return prisma.$transaction(async (tx) => {
      const result = await tx.outreachCampaign.updateMany({
        where: { id: campaignId, status: { in: ["DRAFT", "RUNNING", "PAUSED"] } },
        data: { status: "CANCELED", finishedAt: new Date() },
      });
      if (result.count !== 1) return false;
      await tx.outreachCampaignRecipient.updateMany({
        where: { campaignId, status: "PENDING" },
        data: { status: "SKIPPED", error: "Campanha cancelada" },
      });
      return true;
    });
  }

  // ─── Destinatários ─────────────────────────────────────────────────────────

  async addRecipients(campaignId: string, leadIds: string[]): Promise<void> {
    const CHUNK = 500;
    for (let i = 0; i < leadIds.length; i += CHUNK) {
      await prisma.outreachCampaignRecipient.createMany({
        data: leadIds.slice(i, i + CHUNK).map((leadId) => ({ campaignId, leadId })),
        skipDuplicates: true,
      });
    }
  }

  async findNextPendingRecipient(campaignId: string): Promise<IOutreachRecipientWithLead | null> {
    return prisma.outreachCampaignRecipient.findFirst({
      where: { campaignId, status: "PENDING", lead: { score: { gte: await getMinLevel() } } },
      orderBy: [{ lead: { score: "desc" } }, { createdAt: "asc" }, { id: "asc" }],
      include: { lead: { select: LEAD_SELECT } },
    });
  }

  async claimRecipient(recipientId: string, attemptedAt: Date): Promise<boolean> {
    const result = await prisma.outreachCampaignRecipient.updateMany({
      where: { id: recipientId, status: "PENDING" },
      data: { status: "SENDING", attemptedAt },
    });
    return result.count === 1;
  }

  async markRecipientSkipped(recipientId: string, reason: string): Promise<void> {
    await prisma.outreachCampaignRecipient.updateMany({
      where: { id: recipientId, status: "PENDING" },
      data: { status: "SKIPPED", error: reason },
    });
  }

  async markRecipientInvalidNumber(recipientId: string, leadId: string): Promise<void> {
    await prisma.$transaction(async (tx) => {
      await tx.outreachCampaignRecipient.update({
        where: { id: recipientId },
        data: { status: "SKIPPED", error: "Número sem WhatsApp" },
      });
      await tx.outreachLead.update({ where: { id: leadId }, data: { status: "INVALID" } });
    });
  }

  async markRecipientSent(params: {
    recipientId: string;
    leadId: string;
    providerId: string | null;
    sentAt: Date;
    leadWasNew: boolean;
  }): Promise<void> {
    await prisma.$transaction(async (tx) => {
      await tx.outreachCampaignRecipient.update({
        where: { id: params.recipientId },
        data: { status: "SENT", sentAt: params.sentAt, providerId: params.providerId, error: null },
      });
      await tx.outreachLead.update({
        where: { id: params.leadId },
        data: {
          lastContactedAt: params.sentAt,
          ...(params.leadWasNew ? { status: "SENT" as const } : {}),
        },
      });
    });
  }

  async markRecipientFailed(recipientId: string, error: string, providerId?: string): Promise<void> {
    await prisma.outreachCampaignRecipient.update({
      where: { id: recipientId },
      data: { status: "FAILED", error: error.slice(0, 500), providerId },
    });
  }

  async markRecipientFailedByProviderId(providerId: string, error: string): Promise<string | null> {
    const recipient = await prisma.outreachCampaignRecipient.findFirst({
      where: { providerId, status: "SENT" },
      select: { id: true, campaignId: true },
    });
    if (!recipient) return null;
    await prisma.outreachCampaignRecipient.update({
      where: { id: recipient.id },
      data: { status: "FAILED", error: error.slice(0, 500) },
    });
    return recipient.campaignId;
  }

  async releaseRecipient(recipientId: string, error: string): Promise<void> {
    await prisma.outreachCampaignRecipient.updateMany({
      where: { id: recipientId, status: "SENDING" },
      data: { status: "PENDING", error: error.slice(0, 500) },
    });
  }

  // ─── Métricas ──────────────────────────────────────────────────────────────

  async findLastSentAt(category: string): Promise<Date | null> {
    const last = await prisma.outreachCampaignRecipient.findFirst({
      where: { status: "SENT", sentAt: { not: null }, campaign: categoryWhere({ category }) },
      orderBy: { sentAt: "desc" },
      select: { sentAt: true },
    });
    return last?.sentAt ?? null;
  }

  async countSentSince(since: Date, scope?: OutreachScope): Promise<number> {
    // O limite diário é um só: campanhas + envios diretos do mesmo número.
    const [fromCampaigns, manual] = await Promise.all([
      prisma.outreachCampaignRecipient.count({
        where: {
          status: "SENT",
          sentAt: { gte: since },
          ...(scope ? { campaign: categoryWhere(scope) } : {}),
        },
      }),
      prisma.outreachManualSend.count({
        where: { kind: "send", status: { not: "ERROR" }, createdAt: { gte: since }, ...categoryWhere(scope) },
      }),
    ]);
    return fromCampaigns + manual;
  }

  async findRecentAttemptStatuses(
    campaignId: string,
    take: number
  ): Promise<OutreachRecipientStatus[]> {
    const rows = await prisma.outreachCampaignRecipient.findMany({
      where: { campaignId, attemptedAt: { not: null } },
      orderBy: { attemptedAt: "desc" },
      take,
      select: { status: true },
    });
    return rows.map((row) => row.status);
  }

  async refreshCounts(campaignId: string): Promise<void> {
    const grouped = await prisma.outreachCampaignRecipient.groupBy({
      by: ["status"],
      where: { campaignId },
      _count: { _all: true },
    });
    const count = (status: string) =>
      grouped.find((row) => row.status === status)?._count._all ?? 0;
    await prisma.outreachCampaign.update({
      where: { id: campaignId },
      data: {
        recipientCount: grouped.reduce(
          (sum: number, row: { _count: { _all: number } }) => sum + row._count._all,
          0
        ),
        sentCount: count("SENT"),
        failedCount: count("FAILED"),
        skippedCount: count("SKIPPED"),
      },
    });
  }
}
