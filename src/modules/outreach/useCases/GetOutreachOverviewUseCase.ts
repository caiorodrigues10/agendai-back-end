import { inject, injectable } from "tsyringe";
import { loadOutreachConfig } from "../services/numberLimit";
import type { IOutreachWhatsAppProvider } from "@/shared/container/providers/OutreachWhatsAppProvider/IOutreachWhatsAppProvider";
import type { IOutreachOverview } from "../dtos/IOutreachDTO";
import type { IOutreachCampaignRepository } from "../repositories/IOutreachCampaignRepository";
import type { IOutreachLeadRepository } from "../repositories/IOutreachLeadRepository";
import { getActiveCategory, getOutreachSettings, getOutreachSignals, isOutreachWorkerAlive } from "../services/outreachSettings";
import { sendScope } from "../services/outreachNumbers";
import { isInsideSendWindow, nextSendWindowStart, startOfLocalDay } from "../services/outreachConfig";

@injectable()
export class GetOutreachOverviewUseCase {
  constructor(
    @inject("OutreachCampaignRepository")
    private campaigns: IOutreachCampaignRepository,
    @inject("OutreachLeadRepository")
    private leads: IOutreachLeadRepository,
    @inject("OutreachWhatsAppProvider")
    private whatsapp: IOutreachWhatsAppProvider
  ) {}

  async execute(channel?: string): Promise<IOutreachOverview> {
    const cfg = await loadOutreachConfig(channel ?? (await getActiveCategory()));
    const [instance, leads, sentToday, runningCampaigns] = await Promise.all([
      this.whatsapp.getInstanceStatus(channel),
      this.leads.countByStatus(channel ? { category: channel } : undefined),
      sendScope(channel ?? "global").then((scope) => this.campaigns.countSentSince(startOfLocalDay(new Date(), cfg), scope)),
      this.campaigns.countRunning(),
    ]);

    const [workerAlive, paused, activeCategory] = await Promise.all([
      isOutreachWorkerAlive(), this.whatsapp.isOutboundPaused(), channel ?? getActiveCategory(),
    ]);

    const [webhookOk, signals, settings] = await Promise.all([
      instance.state === "open" ? (this.whatsapp.isWebhookOk?.(channel) ?? null) : null,
      getOutreachSignals(),
      getOutreachSettings(activeCategory),
    ]);

    const now = new Date();
    return {
      activeCategory,
      utcOffsetHours: cfg.utcOffsetHours,
      nextWindowAt: isInsideSendWindow(now, cfg) && sentToday < cfg.dailyLimit ? null : nextSendWindowStart(now, cfg),
      ...signals,
      webhookOk,
      overrideMessage: settings.overrideCampaigns && Boolean(settings.firstMessage),
      workerAlive,
      paused,
      instance,
      limits: {
        dailyLimit: cfg.dailyLimit,
        minDelaySeconds: cfg.minDelayMs / 1_000,
        maxDelaySeconds: cfg.maxDelayMs / 1_000,
        windowStartHour: cfg.windowStartHour,
        windowEndHour: cfg.windowEndHour,
        sendDays: cfg.sendDays,
        recontactDays: cfg.recontactDays,
      },
      sentToday,
      remainingToday: Math.max(0, cfg.dailyLimit - sentToday),
      runningCampaigns,
      leads,
    };
  }
}
