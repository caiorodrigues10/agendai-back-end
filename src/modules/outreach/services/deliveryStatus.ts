import { prisma } from "@/libs/prismaClient";

const DELIVERED = new Set(["DELIVERY_ACK", "READ", "PLAYED"]);

/** Marca a entrega quando a Evolution avisa que a mensagem chegou ao contato. */
export async function markDelivered(providerId: string, status: string): Promise<void> {
  if (!DELIVERED.has(status)) return;
  await prisma.outreachCampaignRecipient.updateMany({
    where: { providerId, deliveredAt: null },
    data: { deliveredAt: new Date() },
  });
}
