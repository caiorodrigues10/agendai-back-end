/**
 * Envio interrompido no meio (servidor, banco ou Redis caíram) ficaria "enviando"
 * para sempre. Não volta para a fila: a mensagem pode ter saído.
 */
const db = async () => (await import("@/libs/prismaClient")).prisma;
const STUCK_MS = 10 * 60_000;

export async function releaseStuckSends(now = Date.now()): Promise<number> {
  const prisma = await db();
  const where = { status: "SENDING" as const, attemptedAt: { lt: new Date(now - STUCK_MS) } };
  const stuck = await prisma.outreachCampaignRecipient.findMany({ where, select: { campaignId: true } });
  if (!stuck.length) return 0;
  const { count } = await prisma.outreachCampaignRecipient.updateMany({
    where,
    data: { status: "FAILED", error: "SEM_CONFIRMACAO: envio interrompido; confira no celular antes de reenviar" },
  });
  const { container } = await import("tsyringe");
  const campaigns = container.resolve<{ refreshCounts(id: string): Promise<unknown> }>("OutreachCampaignRepository");
  for (const id of new Set(stuck.map((r) => r.campaignId))) await campaigns.refreshCounts(id);
  return count;
}
