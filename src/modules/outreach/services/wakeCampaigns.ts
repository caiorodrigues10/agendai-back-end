/**
 * Depois de mudar horário ou limite, quem está esperando é reavaliado na hora.
 * O ciclo confere o intervalo desde o último envio, então salvar várias vezes
 * não dispara mensagens em sequência.
 */
import { getRedisConnection } from "@/shared/infra/queue/redisConnection";
import { enqueueOutreachCampaign, promoteOutreachCampaignJob } from "@/shared/infra/queue/outreachQueue";

export const BLOCKED_BY_RULES = ["fora da janela de envio", "cota diária atingida", "limite diário da categoria atingido", "próximo envio", "próximo envio após falha"];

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
