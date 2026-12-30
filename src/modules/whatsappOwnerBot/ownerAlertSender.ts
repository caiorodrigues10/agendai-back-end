import { instanceForPhone } from "@/shared/services/platformNumbers";
import { prisma } from "@/libs/prismaClient";
import { enqueueWhatsApp } from "@/shared/infra/queue";
import { normalizeWhatsAppPhone } from "@/shared/services/evolutionApiService";
import { getPlatformWhatsAppSettings } from "@/shared/services/platformWhatsAppSettings";
import { evaluateBarbershopAccess } from "@/shared/services/barbershopAccessPolicy";
import { hashNotificationDestination } from "@/modules/notifications/services/notificationSecurity";
import { hasOwnerBotAccess } from "./ownerBotSubscription";
import {
  getOwnerBotPreferences,
  shouldSendOwnerAlert,
  type OwnerBotAlertType,
} from "./ownerBotPreferences";
import { OwnerBotRepository } from "./ownerBotRepository";

/**
 * Enfileira um aviso para os números do dono, respeitando plano, preferências,
 * pausa global e opt-out. A `key` impede o mesmo aviso de sair duas vezes.
 */
export async function queueOwnerAlert(
  barbershopId: string,
  alert: { key: string; message: string; sourceId: string; type?: OwnerBotAlertType }
): Promise<number> {
  const repo = new OwnerBotRepository();
  if (!(await hasOwnerBotAccess(barbershopId))) return 0;
  const prefs = await getOwnerBotPreferences(repo, barbershopId);
  if (!shouldSendOwnerAlert(prefs, alert.type)) return 0;
  const platform = await getPlatformWhatsAppSettings();
  if (platform.outboundPaused || !platform.ownerBotGloballyEnabled) return 0;

  let queued = 0;
  for (const recipient of await repo.findActiveOwnerRecipientsByShop(barbershopId)) {
    const access = await evaluateBarbershopAccess({
      barbershopId,
      userId: recipient.userId,
      role: "OWNER",
      requirements: ["SUBSCRIPTION"],
    });
    if (!access.allowed) continue;
    const phone = normalizeWhatsAppPhone(recipient.normalizedPhone.trim());
    if (!/^\d{12,15}$/.test(phone)) continue;
    const destinationHash = hashNotificationDestination(phone);
    const suppressed = await prisma.notificationSuppression.findFirst({
      where: {
        scopeKey: { in: ["global", barbershopId] },
        channel: "WHATSAPP",
        destinationHash,
        active: true,
      },
      select: { id: true },
    });
    if (suppressed) continue;
    await enqueueWhatsApp({
      phone,
      message: alert.message,
      platform: true,
      instanceName: await instanceForPhone(phone),
      deduplicationKey: `${alert.key}:${destinationHash.slice(0, 16)}`,
      notificationType: "MANUAL",
      barbershopId,
      sourceType: "OWNER_ALERT",
      sourceId: alert.sourceId,
    });
    queued += 1;
  }
  return queued;
}
