/** Uma linha por número de divulgação, para ver de uma vez o que precisa de atenção. */
import { loadOutreachConfig } from "./numberLimit";
import { container } from "tsyringe";
import type { IOutreachWhatsAppProvider } from "@/shared/container/providers/OutreachWhatsAppProvider/IOutreachWhatsAppProvider";
import type { IOutreachCampaignRepository } from "../repositories/IOutreachCampaignRepository";
import { startOfLocalDay } from "./outreachConfig";
import { listOwnNumbers, sendScope } from "./outreachNumbers";
import { categoryWhere } from "./outreachScope";
import { recordConnection } from "./connectionLog";
import { getActiveCategory } from "./outreachSettings";

const db = async () => (await import("@/libs/prismaClient")).prisma;

export async function getNumbersSummary() {
  const prisma = await db();
  const general = await loadOutreachConfig();
  const whatsapp = container.resolve<IOutreachWhatsAppProvider>("OutreachWhatsAppProvider");
  const campaigns = container.resolve<IOutreachCampaignRepository>("OutreachCampaignRepository");
  const [own, active] = await Promise.all([listOwnNumbers(), getActiveCategory()]);
  const today = startOfLocalDay(new Date(), general);

  return Promise.all([undefined, ...own].map(async (channel) => {
    const scope = await sendScope(channel ?? "global");
    // No principal só a categoria ativa envia.
    const category = channel ?? active;
    const { dailyLimit } = await loadOutreachConfig(category);
    const open = { category, status: { in: ["RUNNING" as const, "PAUSED" as const] } };
    const [instance, sentToday, pending, campaignFailures, manualFailures, live] = await Promise.all([
      whatsapp.getInstanceStatus(channel),
      campaigns.countSentSince(today, { category }),
      prisma.outreachCampaignRecipient.count({ where: { status: "PENDING", campaign: open } }),
      prisma.outreachCampaignRecipient.count({
        where: { status: "FAILED", campaign: { status: { in: ["RUNNING", "PAUSED"] }, ...categoryWhere(scope) } },
      }),
      prisma.outreachManualSend.count({ where: { kind: { not: "test" }, status: "ERROR", createdAt: { gte: today }, ...categoryWhere(scope) } }),
      prisma.outreachCampaign.findMany({ where: open, select: { status: true, pauseReason: true } }),
    ]);
    // Reserva para quando o aviso da Evolution não chega.
    await recordConnection(channel, instance.state).catch(() => undefined);
    return {
      channel: channel ?? "",
      state: instance.state,
      sentToday,
      dailyLimit,
      pending,
      failures: campaignFailures + manualFailures,
      running: live.some((c) => c.status === "RUNNING"),
      pauseReason: live.find((c) => c.status === "PAUSED")?.pauseReason ?? null,
    };
  }));
}
