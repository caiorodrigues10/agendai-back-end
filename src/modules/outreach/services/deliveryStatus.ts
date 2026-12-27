import { prisma } from "@/libs/prismaClient";
import { getModuleLogger } from "@/shared/utils/logger";

const logger = getModuleLogger("outreach:delivery");

const DELIVERED = new Set(["DELIVERY_ACK", "READ", "PLAYED"]);

/**
 * Aplica a confirmação da Evolution. Um envio que ficou sem confirmação volta
 * para enviado quando ela chega atrasada. Devolve a campanha recuperada.
 */
export async function applyConfirmation(providerId: string, status: string): Promise<string | null> {
  const delivered = DELIVERED.has(status);
  if (!delivered && status !== "SERVER_ACK") return null;

  const late = await prisma.outreachCampaignRecipient.findFirst({
    where: { providerId, status: "FAILED", error: { startsWith: "SEM_CONFIRMACAO" } },
    select: { id: true, campaignId: true, leadId: true, attemptedAt: true },
  });
  if (late) {
    const sentAt = late.attemptedAt ?? new Date();
    await prisma.$transaction([
      prisma.outreachCampaignRecipient.update({
        where: { id: late.id },
        data: { status: "SENT", sentAt, error: null },
      }),
      prisma.outreachLead.updateMany({ where: { id: late.leadId }, data: { lastContactedAt: sentAt } }),
      prisma.outreachLead.updateMany({ where: { id: late.leadId, status: "NEW" }, data: { status: "SENT" } }),
    ]);
  }

  if (delivered) {
    await prisma.outreachCampaignRecipient.updateMany({
      where: { providerId, status: "SENT", deliveredAt: null },
      data: { deliveredAt: new Date() },
    });
  }
  return late?.campaignId ?? null;
}

/** Registra no log a mudança de entrega de uma mensagem de campanha. */
export async function logCampaignDelivery(providerId: string, status: string, reason?: string): Promise<void> {
  const found = await prisma.outreachCampaignRecipient.findFirst({
    where: { providerId },
    select: { id: true, campaignId: true },
  });
  if (!found) return;
  const info = { origin: "campanha", campaignId: found.campaignId, recipientId: found.id, providerId, status, ...(reason ? { reason } : {}) };
  if (status === "ERROR") logger.warn(info, "Entrega falhou");
  else logger.info(info, "Entrega atualizada");
}
