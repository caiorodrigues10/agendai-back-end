/**
 * Fila em lotes: cada campanha em andamento tem no máximo um lote em aberto.
 * O próximo só entra quando o anterior acaba.
 */
const BATCH = 5_000;

export async function topUpQueue(): Promise<void> {
  if (process.env.OUTREACH_CONTINUOUS?.trim() === "false") return;
  const { prisma } = await import("@/libs/prismaClient");
  const running = await prisma.outreachCampaign.findMany({
    where: { status: "RUNNING" },
    select: { id: true, category: true },
  });

  for (const { id: campaignId, category } of running) {
    const open = await prisma.outreachCampaignRecipient.count({
      where: { campaignId, status: { in: ["PENDING", "SENDING"] } },
    });
    if (open > 0) continue;
    // Só quem ainda não está nesta campanha.
    const leads = await prisma.outreachLead.findMany({
      where: { status: "NEW", category: category ?? "global", recipients: { none: { campaignId } } },
      orderBy: { createdAt: "asc" },
      take: BATCH,
      select: { id: true },
    });
    if (!leads.length) continue;
    await prisma.outreachCampaignRecipient.createMany({
      data: leads.map((lead) => ({ campaignId, leadId: lead.id })),
      skipDuplicates: true,
    });
    const recipientCount = await prisma.outreachCampaignRecipient.count({ where: { campaignId } });
    await prisma.outreachCampaign.update({ where: { id: campaignId }, data: { recipientCount } });
  }
}
