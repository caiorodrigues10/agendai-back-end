import { prisma } from "@/libs/prismaClient";
import { AppError } from "@/shared/errors/AppError";
import { canOwnerConfigureNotification, listNotificationPreferences } from "./notificationRegistry";

type Preference = { channel: "WHATSAPP"; type: string; enabled: boolean };

export async function readPreferences(shopId: string) {
  const stored = await prisma.notificationPreference.findMany({ where: { barbershopId: shopId } });
  const values = new Map(stored.map((item: (typeof stored)[number]) => [`${item.channel}:${item.type}`, item.enabled]));
  return listNotificationPreferences().map((item) => ({
    channel: item.channel,
    type: item.type,
    label: item.label,
    enabled: values.get(`${item.channel}:${item.type}`) ?? item.defaultEnabled,
  }));
}

export async function updatePreferences(shopId: string, preferences: Preference[]) {
  if (preferences.some((item) => !canOwnerConfigureNotification(item.type))) {
    throw new AppError("Tipo de notificação não configurável", 400);
  }
  await prisma.$transaction(async tx => {
    for (const item of preferences) {
      const key = { barbershopId: shopId, channel: item.channel, type: item.type };
      await tx.notificationPreference.upsert({
        where: { barbershopId_channel_type: key },
        create: { ...key, enabled: item.enabled },
        update: { enabled: item.enabled },
      });
    }
  });
  return readPreferences(shopId);
}
