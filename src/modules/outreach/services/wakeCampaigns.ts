/**
 * Depois de mudar horário ou limite, só as campanhas paradas por essas regras
 * são acordadas. Quem está no intervalo entre duas mensagens continua esperando,
 * para que salvar várias vezes não dispare envios em sequência.
 */
import { getRedisConnection } from "@/shared/infra/queue/redisConnection";
import { enqueueOutreachCampaign, promoteOutreachCampaignJob } from "@/shared/infra/queue/outreachQueue";

export const BLOCKED_BY_RULES = ["fora da janela de envio", "cota diária atingida", "limite diário da categoria atingido"];

export async function wakeBlockedCampaigns(): Promise<void> {
  const { prisma } = await import("@/libs/prismaClient");
  const running = await prisma.outreachCampaign.findMany({ where: { status: "RUNNING" }, select: { id: true } });
  await Promise.allSettled(
    running.map(async ({ id }) => {
      // Recria o relógio se ele sumiu e espera um ciclo que esteja em andamento.
      await enqueueOutreachCampaign(id);
      const raw = await getRedisConnection().get(`outreach:next:${id}`);
      const reason = raw ? (JSON.parse(raw) as { reason?: string }).reason : undefined;
      if (reason && BLOCKED_BY_RULES.includes(reason)) await promoteOutreachCampaignJob(id);
    })
  );
}
