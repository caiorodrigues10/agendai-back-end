import webpush from "web-push";
import { prisma } from "@/libs/prismaClient";

export interface PushMessage {
  title: string;
  body: string;
  url?: string;
  tag?: string;
  date?: string;
}

function configured() {
  return Boolean(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY && process.env.VAPID_SUBJECT);
}

function configure() {
  if (configured()) {
    webpush.setVapidDetails(
      process.env.VAPID_SUBJECT!,
      process.env.VAPID_PUBLIC_KEY!,
      process.env.VAPID_PRIVATE_KEY!,
    );
  }
}

export function getPushPublicKey() {
  return process.env.VAPID_PUBLIC_KEY ?? null;
}

export async function sendPushToBarbershop(barbershopId: string, message: PushMessage) {
  if (!configured()) return { sent: 0, skipped: true };
  configure();
  const subscriptions = await prisma.pushSubscription.findMany({ where: { barbershopId } });
  let sent = 0;
  for (const item of subscriptions) {
    try {
      await webpush.sendNotification(
        { endpoint: item.endpoint, keys: { p256dh: item.p256dh, auth: item.auth } },
        JSON.stringify(message),
      );
      sent += 1;
      await prisma.pushSubscription.update({ where: { id: item.id }, data: { lastUsedAt: new Date() } });
    } catch (error: unknown) {
      const status = typeof error === "object" && error && "statusCode" in error
        ? (error as { statusCode?: number }).statusCode
        : undefined;
      if (status === 404 || status === 410) {
        await prisma.pushSubscription.delete({ where: { id: item.id } }).catch(() => undefined);
      }
    }
  }
  return { sent, skipped: false };
}
