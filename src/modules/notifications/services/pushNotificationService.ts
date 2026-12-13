import { resolveActiveSession } from "@/modules/auth/services/activeShopSession";
import { AppError } from "@/shared/errors/AppError";
import { getModuleLogger } from "@/shared/utils/logger";
import { isPushEndpoint, readVapid, sendWebPush } from "../infra/webPush";
import {
  findShopSubscriptions,
  findSubscriberIdentities,
  markSubscriptionsUsed,
  removeExpiredSubscriptions,
  type SubscriptionVersion,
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

async function findOwnerSubscriptions(barbershopId: string, device?: DeviceFilter, excludeUserId?: string) {
  const items = await findShopSubscriptions(barbershopId, device, excludeUserId);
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

export { resetPushConfigForTests } from "../infra/webPush";

export interface PushSendOptions {
  /** Não envia para este usuário (ex.: quem fez a ação já viu a tela). */
  excludeUserId?: string;
  /** Segundos que o serviço de push (FCM/APNs/Mozilla) guarda a mensagem se o aparelho estiver offline. */
  ttlSeconds?: number;
  /** "high" acorda o aparelho (Android Doze / iOS). Use só para eventos que pedem ação. */
  urgency?: "very-low" | "low" | "normal" | "high";
}

export interface PushSendResult {
  sent: number;
  failed: number;
  removed: number;
  skipped: boolean;
}

const DEFAULT_TTL_SECONDS = 60 * 60 * 24;
const SEND_CONCURRENCY = 10;
const MAX_TITLE = 80;
const MAX_BODY = 240;

function truncate(value: string, max: number) {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

export async function sendPushToBarbershop(
  barbershopId: string,
  message: PushMessage,
  options: PushSendOptions = {},
): Promise<PushSendResult> {
  try {
    return await deliver(barbershopId, message, options);
  } catch {
    logger.error({ barbershopId }, "Erro inesperado no envio de push");
    return { sent: 0, failed: 0, removed: 0, skipped: true };
  }
}

export async function testDevicePush(barbershopId: string, userId: string, endpoint?: string) {
  const { sent, skipped } = await deliver(barbershopId, {
    title: "Agenda Já",
    body: "As notificações push estão ativas neste dispositivo.",
    url: "/app/settings?section=notifications",
    tag: "agendai-push-test",
  }, {}, { userId, endpoint });
  return { sent, skipped };
}

async function deliver(
  barbershopId: string,
  message: PushMessage,
  options: PushSendOptions,
  device?: DeviceFilter,
): Promise<PushSendResult> {
  const result = { sent: 0, failed: 0, removed: 0, skipped: false };
  const vapid = readVapid();
  if (!vapid) return { ...result, skipped: true };
  const subscriptions = await findOwnerSubscriptions(barbershopId, device, options.excludeUserId);
  // Versões anteriores do PWA enviavam um teste sem endpoint.
  if (device && !device.endpoint && subscriptions.length > 1) {
    throw new AppError("Atualize o aplicativo para escolher o dispositivo de teste", 400);
  }
  const payload = JSON.stringify({
    ...message,
    title: truncate(message.title, MAX_TITLE),
    body: truncate(message.body, MAX_BODY),
  });
  const request = { TTL: options.ttlSeconds ?? DEFAULT_TTL_SECONDS, urgency: options.urgency ?? "normal" };
  const delivered: SubscriptionVersion[] = [];
  const expired: SubscriptionVersion[] = [];
  for (let i = 0; i < subscriptions.length; i += SEND_CONCURRENCY) {
    const batch = subscriptions.slice(i, i + SEND_CONCURRENCY);
    const statuses = await Promise.all(batch.map(item =>
      isPushEndpoint(item.endpoint) ? sendWebPush(item, payload, vapid, request) : "failed"
    ));
    statuses.forEach((status, index) => {
      const { id, updatedAt } = batch[index];
      if (status === "sent") {
        delivered.push({ id, updatedAt });
        result.sent++;
      } else {
        result.failed++;
        if (status === "expired") expired.push({ id, updatedAt });
        else logger.warn({ subscriptionId: id }, "Provedor não confirmou a entrega do push");
      }
    });
  }
  if (delivered.length) {
    await markSubscriptionsUsed(delivered).catch(() => logger.warn("Falha ao atualizar assinaturas push"));
  }
  if (expired.length) {
    const removed = await removeExpiredSubscriptions(expired).catch(() => {
      logger.warn("Falha ao remover assinaturas expiradas");
      return { count: 0 };
    });
    result.removed = removed.count;
  }
  return result;
}
