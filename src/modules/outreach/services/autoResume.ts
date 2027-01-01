/**
 * Campanha pausada pelo próprio sistema (sem confirmação ou falhas seguidas)
 * volta sozinha depois de 15 min. Pausa manual não volta.
 */
import { container } from "tsyringe";
import { getRedisConnection } from "@/shared/infra/queue/redisConnection";
import type { IOutreachWhatsAppProvider } from "@/shared/container/providers/OutreachWhatsAppProvider/IOutreachWhatsAppProvider";
import { ResumeCampaignUseCase } from "../useCases/ResumeCampaignUseCase";
import { getModuleLogger } from "@/shared/utils/logger";

const logger = getModuleLogger("outreach:auto-resume");
export const RESUME_AFTER_MS = 15 * 60_000;
const AUTO_REASONS = ["sem confirmação de entrega", "falhas seguidas"];
const key = (id: string) => `outreach:paused-at:${id}`;

export async function autoResumeCampaigns(now = Date.now()): Promise<void> {
  const { prisma } = await import("@/libs/prismaClient");
  const redis = getRedisConnection();
  const campaigns = await prisma.outreachCampaign.findMany({
    where: { status: { in: ["RUNNING", "PAUSED"] } },
    select: { id: true, category: true, status: true, pauseReason: true },
  });
  for (const { id, category, status, pauseReason } of campaigns) {
    if (status !== "PAUSED" || !AUTO_REASONS.some((r) => pauseReason?.includes(r))) {
      await redis.del(key(id));
      continue;
    }
    // O relógio começa na primeira vez que a pausa é vista (até 5 min depois).
    await redis.set(key(id), String(now), "EX", 86_400, "NX");
    if (now - Number(await redis.get(key(id))) < RESUME_AFTER_MS) continue;
    try {
      const whatsapp = container.resolve<IOutreachWhatsAppProvider>("OutreachWhatsAppProvider");
      if ((await whatsapp.getInstanceStatus(category ?? "global")).state !== "open") continue;
      await container.resolve(ResumeCampaignUseCase).execute(id);
      await redis.del(key(id));
      logger.info({ campaignId: id }, "Campanha retomada automaticamente");
    } catch (err) {
      // Ex.: categoria inativa. Tenta de novo no próximo ciclo sem travar as outras.
      logger.warn({ err, campaignId: id }, "Não foi possível retomar a campanha");
    }
  }
}
