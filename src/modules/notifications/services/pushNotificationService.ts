import { resolveActiveSession } from "@/modules/auth/services/activeShopSession";
import { AppError } from "@/shared/errors/AppError";
import { getModuleLogger } from "@/shared/utils/logger";
import { isPushEndpoint, readVapid, sendWebPush } from "../infra/webPush";
import {
  findShopSubscriptions,
  findSubscriberIdentities,
  markSubscriptionUsed,
  removeExpiredSubscription,
  removeSubscription,
  saveSubscription,
  type BrowserSubscription,
} from "../repositories/pushSubscriptions";

const logger = getModuleLogger("push-notifications");

export interface PushMessage {
  title: string;
  body: string;
  url?: string;
  tag?: string;
  date?: string;
}

export function getPushPublicKey() {
  return readVapid()?.publicKey ?? null;
}

export function subscribeDevice(userId: string, barbershopId: string, device: BrowserSubscription) {
  if (!isPushEndpoint(device.endpoint)) throw new AppError("Provedor de push não suportado", 400);
  return saveSubscription(userId, barbershopId, device);
}

export function unsubscribeDevice(userId: string, endpoint: string) {
  return removeSubscription(userId, endpoint);
}

type DeviceFilter = { userId: string; endpoint?: string };

async function findOwnerSubscriptions(barbershopId: string, device?: DeviceFilter) {
  const items = await findShopSubscriptions(barbershopId, device);
  if (!items.length) return [];
  const userIds = [...new Set(items.map(item => item.userId))];
  const identities = await findSubscriberIdentities(barbershopId, userIds);
  const owners = new Set<string>();
  for (const user of identities) {
    const session = await resolveActiveSession(user, barbershopId);
    if (session.barbershopId === barbershopId && session.role === "OWNER") owners.add(user.id);
  }
  return items.filter(item => owners.has(item.userId));
}

export async function isDeviceEnabled(barbershopId: string, userId: string, endpoint: string) {
  // Uma indisponibilidade temporária do provedor não revoga o vínculo salvo.
  if (!isPushEndpoint(endpoint)) return false;
  return (await findOwnerSubscriptions(barbershopId, { userId, endpoint })).length > 0;
}

export function sendPushToBarbershop(barbershopId: string, message: PushMessage) {
  return deliver(barbershopId, message);
}

export function testDevicePush(barbershopId: string, userId: string, endpoint?: string) {
  return deliver(barbershopId, {
    title: "Agenda Já",
    body: "As notificações push estão ativas neste dispositivo.",
    url: "/app/settings?section=notifications",
    tag: "agendai-push-test",
  }, { userId, endpoint });
}

async function deliver(
  barbershopId: string,
  message: PushMessage,
  device?: DeviceFilter,
) {
  const vapid = readVapid();
  if (!vapid) return { sent: 0, skipped: true };
  const subscriptions = await findOwnerSubscriptions(barbershopId, device);
  // Versões anteriores do PWA enviavam um teste sem endpoint.
  if (device && !device.endpoint && subscriptions.length > 1) {
    throw new AppError("Atualize o aplicativo para escolher o dispositivo de teste", 400);
  }
  let sent = 0;
  for (const item of subscriptions) {
    if (!isPushEndpoint(item.endpoint)) continue;
    try {
      const status = await sendWebPush(item, JSON.stringify(message), vapid);
      if (status === "expired") {
        await removeExpiredSubscription(item);
      } else if (status === "sent") {
        sent += 1;
        await markSubscriptionUsed(item);
      } else {
        logger.warn("Provedor não confirmou a entrega do push");
      }
    } catch {
      // Não registrar URLs, chaves ou o conteúdo do push.
      logger.warn("Falha ao atualizar assinatura push");
    }
  }
  return { sent, skipped: false };
}
