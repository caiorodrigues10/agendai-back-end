import { AppError } from "@/shared/errors/AppError";

/** Apaga uma campanha cancelada e a lista de destinatários dela. */
export async function deleteCampaign(id: string): Promise<void> {
  const { prisma } = await import("@/libs/prismaClient");
  // Envios das últimas 24 h ainda contam no limite diário e na proteção do número.
  const since = new Date(Date.now() - 86_400_000);
  const recent = await prisma.outreachCampaignRecipient.count({
    where: { campaignId: id, OR: [{ sentAt: { gte: since } }, { attemptedAt: { gte: since } }] },
  });
  if (recent) throw new AppError("Esta campanha enviou nas últimas 24 h. Exclua depois desse prazo.", 409);
  const { count } = await prisma.outreachCampaign.deleteMany({ where: { id, status: "CANCELED" } });
  if (!count) throw new AppError("Só é possível excluir campanhas canceladas", 409);
}
