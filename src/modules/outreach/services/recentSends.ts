/** Envios recentes de um número (campanhas e diretos), para conferir a saúde dele. */
import { sendScope } from "./outreachNumbers";
import { categoryWhere } from "./outreachScope";

const db = async () => (await import("@/libs/prismaClient")).prisma;

export async function recentSends(channel: string | undefined, since: Date, until: Date) {
  const prisma = await db();
  const scope = await sendScope(channel ?? "global");
  const [manual, campaign] = await Promise.all([
    prisma.outreachManualSend.findMany({
      where: { kind: "send", providerId: { not: null }, createdAt: { gte: since, lte: until }, ...categoryWhere(scope) },
      select: { providerId: true, status: true, createdAt: true },
      orderBy: { createdAt: "desc" },
      take: 100,
    }),
    prisma.outreachCampaignRecipient.findMany({
      where: { providerId: { not: null }, attemptedAt: { gte: since, lte: until }, campaign: categoryWhere(scope) },
      select: { providerId: true, status: true, deliveredAt: true, attemptedAt: true },
      orderBy: { attemptedAt: "desc" },
      take: 100,
    }),
  ]);
  return [
    ...manual.map((r) => ({ id: r.providerId!, at: r.createdAt.getTime(), delivered: r.status === "DELIVERED" || r.status === "READ" })),
    ...campaign.map((r) => ({ id: r.providerId!, at: r.attemptedAt!.getTime(), delivered: r.status === "SENT" && r.deliveredAt !== null })),
  ].sort((a, b) => b.at - a.at);
}

export async function lastSentId(channel: string | undefined, since: Date, until: Date): Promise<string | null> {
  return (await recentSends(channel, since, until))[0]?.id ?? null;
}
