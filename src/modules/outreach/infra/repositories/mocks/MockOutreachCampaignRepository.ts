import { randomUUID } from "node:crypto";
import type {
  IListRecipientsQuery,
  IOutreachCampaign,
  IOutreachCampaignDetail,
  IOutreachRecipient,
  IOutreachRecipientWithLead,
  IPaginated,
  OutreachRecipientStatus,
} from "../../../dtos/IOutreachDTO";
import type {
  ICreateCampaignData,
  IOutreachCampaignRepository,
} from "../../../repositories/IOutreachCampaignRepository";
import type { MockOutreachLeadRepository } from "./MockOutreachLeadRepository";

/** Mock em memória: preserva o contrato do repositório real (LSP). */
export class MockOutreachCampaignRepository implements IOutreachCampaignRepository {
  campaigns: IOutreachCampaign[] = [];
  recipients: IOutreachRecipient[] = [];

  constructor(private leadRepo: MockOutreachLeadRepository) {}

  private withLead(recipient: IOutreachRecipient): IOutreachRecipientWithLead {
    const lead = this.leadRepo.leads.find((item) => item.id === recipient.leadId)!;
    return {
      ...recipient,
      lead: {
        id: lead.id,
        phone: lead.phone,
        name: lead.name,
        status: lead.status,
        lastContactedAt: lead.lastContactedAt,
      },
    };
  }

  /** Usado pelo MockOutreachLeadRepository.optOut. */
  skipPendingForLead(leadId: string, reason: string) {
    for (const recipient of this.recipients) {
      if (recipient.leadId === leadId && recipient.status === "PENDING") {
        recipient.status = "SKIPPED";
        recipient.error = reason;
      }
    }
  }

  async create(data: ICreateCampaignData) {
    const now = new Date();
    const campaign: IOutreachCampaign = {
      id: randomUUID(),
      pauseReason: null,
      recipientCount: 0,
      sentCount: 0,
      failedCount: 0,
      skippedCount: 0,
      startedAt: null,
      finishedAt: null,
      status: "DRAFT",
      createdAt: now,
      updatedAt: now,
      ...data,
    };
    this.campaigns.push(campaign);
    return campaign;
  }

  async findById(id: string) {
    return this.campaigns.find((campaign) => campaign.id === id) ?? null;
  }

  async findDetailById(id: string): Promise<IOutreachCampaignDetail | null> {
    const campaign = await this.findById(id);
    if (!campaign) return null;
    const progress: Partial<Record<OutreachRecipientStatus, number>> = {};
    for (const recipient of this.recipients.filter((item) => item.campaignId === id)) {
      progress[recipient.status] = (progress[recipient.status] ?? 0) + 1;
    }
    return { ...campaign, progress };
  }

  async list(page: number, limit: number): Promise<IPaginated<IOutreachCampaign>> {
    const start = (page - 1) * limit;
    return {
      data: this.campaigns.slice(start, start + limit),
      meta: { page, limit, total: this.campaigns.length },
    };
  }

  async listRecipients(
    campaignId: string,
    query: IListRecipientsQuery
  ): Promise<IPaginated<IOutreachRecipientWithLead>> {
    const filtered = this.recipients.filter(
      (item) => item.campaignId === campaignId && (!query.status || item.status === query.status)
    );
    const start = (query.page - 1) * query.limit;
    return {
      data: filtered.slice(start, start + query.limit).map((item) => this.withLead(item)),
      meta: { page: query.page, limit: query.limit, total: filtered.length },
    };
  }

  async countRunning() {
    return this.campaigns.filter((campaign) => campaign.status === "RUNNING").length;
  }

  private transition(
    campaignId: string,
    from: IOutreachCampaign["status"][],
    patch: Partial<IOutreachCampaign>
  ): boolean {
    const campaign = this.campaigns.find((item) => item.id === campaignId);
    if (!campaign || !from.includes(campaign.status)) return false;
    Object.assign(campaign, patch);
    return true;
  }

  async start(campaignId: string, recipientCount: number) {
    return this.transition(campaignId, ["DRAFT"], {
      status: "RUNNING",
      startedAt: new Date(),
      recipientCount,
      pauseReason: null,
    });
  }

  async pause(campaignId: string, reason: string) {
    return this.transition(campaignId, ["RUNNING"], { status: "PAUSED", pauseReason: reason });
  }

  async resume(campaignId: string) {
    return this.transition(campaignId, ["PAUSED"], { status: "RUNNING", pauseReason: null });
  }

  async resumeCanceled(campaignId: string) {
    const campaign = this.campaigns.find((item) => item.id === campaignId);
    if (!campaign || campaign.status !== "CANCELED") return false;
    campaign.status = campaign.startedAt ? "RUNNING" : "DRAFT";
    campaign.finishedAt = null;
    campaign.pauseReason = null;
    for (const recipient of this.recipients) {
      if (
        recipient.campaignId === campaignId &&
        recipient.status === "SKIPPED" &&
        recipient.error === "Campanha cancelada"
      ) {
        recipient.status = "PENDING";
        recipient.error = null;
      }
    }
    return true;
  }

  async complete(campaignId: string) {
    return this.transition(campaignId, ["RUNNING"], {
      status: "COMPLETED",
      finishedAt: new Date(),
    });
  }

  async cancel(campaignId: string) {
    const ok = this.transition(campaignId, ["DRAFT", "RUNNING", "PAUSED"], {
      status: "CANCELED",
      finishedAt: new Date(),
    });
    if (!ok) return false;
    for (const recipient of this.recipients) {
      if (recipient.campaignId === campaignId && recipient.status === "PENDING") {
        recipient.status = "SKIPPED";
        recipient.error = "Campanha cancelada";
      }
    }
    return true;
  }

  async addRecipients(campaignId: string, leadIds: string[]) {
    for (const leadId of leadIds) {
      if (this.recipients.some((item) => item.campaignId === campaignId && item.leadId === leadId))
        continue;
      this.recipients.push({
        id: randomUUID(),
        campaignId,
        leadId,
        status: "PENDING",
        error: null,
        providerId: null,
        attemptedAt: null,
        sentAt: null,
        createdAt: new Date(),
      });
    }
  }

  async findNextPendingRecipient(campaignId: string) {
    const recipient = this.recipients.find(
      (item) => item.campaignId === campaignId && item.status === "PENDING"
    );
    return recipient ? this.withLead(recipient) : null;
  }

  async claimRecipient(recipientId: string, attemptedAt: Date) {
    const recipient = this.recipients.find((item) => item.id === recipientId);
    if (!recipient || recipient.status !== "PENDING") return false;
    recipient.status = "SENDING";
    recipient.attemptedAt = attemptedAt;
    return true;
  }

  async markRecipientSkipped(recipientId: string, reason: string) {
    const recipient = this.recipients.find((item) => item.id === recipientId);
    if (recipient?.status === "PENDING") {
      recipient.status = "SKIPPED";
      recipient.error = reason;
    }
  }

  async markRecipientInvalidNumber(recipientId: string, leadId: string) {
    const recipient = this.recipients.find((item) => item.id === recipientId);
    if (recipient) {
      recipient.status = "SKIPPED";
      recipient.error = "Número sem WhatsApp";
    }
    const lead = this.leadRepo.leads.find((item) => item.id === leadId);
    if (lead) lead.status = "INVALID";
  }

  async markRecipientSent(params: {
    recipientId: string;
    leadId: string;
    providerId: string | null;
    sentAt: Date;
    leadWasNew: boolean;
  }) {
    const recipient = this.recipients.find((item) => item.id === params.recipientId);
    if (recipient) {
      recipient.status = "SENT";
      recipient.sentAt = params.sentAt;
      recipient.providerId = params.providerId;
      recipient.error = null;
    }
    const lead = this.leadRepo.leads.find((item) => item.id === params.leadId);
    if (lead) {
      lead.lastContactedAt = params.sentAt;
      if (params.leadWasNew) lead.status = "SENT";
    }
  }

  async markRecipientFailed(recipientId: string, error: string, providerId?: string) {
    const recipient = this.recipients.find((item) => item.id === recipientId);
    if (recipient) {
      recipient.status = "FAILED";
      recipient.error = error;
      if (providerId) recipient.providerId = providerId;
    }
  }

  async markRecipientFailedByProviderId(providerId: string, error: string) {
    const recipient = this.recipients.find((item) => item.providerId === providerId && item.status === "SENT");
    if (!recipient) return null;
    recipient.status = "FAILED";
    recipient.error = error;
    return recipient.campaignId;
  }

  async releaseRecipient(recipientId: string, error: string) {
    const recipient = this.recipients.find((item) => item.id === recipientId);
    if (recipient?.status === "SENDING") {
      recipient.status = "PENDING";
      recipient.error = error;
    }
  }

  async countSentSince(since: Date) {
    return this.recipients.filter(
      (item) => item.status === "SENT" && item.sentAt && item.sentAt >= since
    ).length;
  }

  async findRecentAttemptStatuses(campaignId: string, take: number) {
    return this.recipients
      .filter((item) => item.campaignId === campaignId && item.attemptedAt)
      .sort((a, b) => b.attemptedAt!.getTime() - a.attemptedAt!.getTime())
      .slice(0, take)
      .map((item) => item.status);
  }

  async refreshCounts(campaignId: string) {
    const campaign = this.campaigns.find((item) => item.id === campaignId);
    if (!campaign) return;
    const mine = this.recipients.filter((item) => item.campaignId === campaignId);
    campaign.sentCount = mine.filter((item) => item.status === "SENT").length;
    campaign.failedCount = mine.filter((item) => item.status === "FAILED").length;
    campaign.skippedCount = mine.filter((item) => item.status === "SKIPPED").length;
  }
}
