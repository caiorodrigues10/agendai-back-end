import webpush from "web-push";
import { prisma } from "@/libs/prismaClient";
import { getModuleLogger } from "@/shared/utils/logger";

const logger = getModuleLogger("push-notifications");

export interface PushMessage {
  title: string;
  body: string;
  url?: string;
  tag?: string;
  date?: string;
}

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

let vapidApplied = false;

function configured() {
  return Boolean(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY && process.env.VAPID_SUBJECT);
}

/** Aplica as chaves VAPID uma única vez. Chaves malformadas viram "push desligado", nunca exceção. */
function configure(): boolean {
  if (!configured()) return false;
  if (vapidApplied) return true;
  try {
    webpush.setVapidDetails(
      process.env.VAPID_SUBJECT!,
      process.env.VAPID_PUBLIC_KEY!,
      process.env.VAPID_PRIVATE_KEY!,
    );
    vapidApplied = true;
    return true;
  } catch (error) {
    logger.error({ err: error }, "VAPID inválido: push desativado até corrigir as variáveis de ambiente");
    return false;
  }
}

/** Uso exclusivo de testes. */
export function resetPushConfigForTests() {
  vapidApplied = false;
}

export function getPushPublicKey() {
  return process.env.VAPID_PUBLIC_KEY || null;
}

function truncate(value: string, max: number) {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function statusOf(error: unknown): number | undefined {
  return typeof error === "object" && error && "statusCode" in error
    ? (error as { statusCode?: number }).statusCode
    : undefined;
}

/**
 * Envia um push para todos os aparelhos inscritos do salão.
 *
 * Contrato: NUNCA lança. É chamado em "fire-and-forget" (`void`) a partir dos
 * casos de uso; uma falha de push não pode derrubar um agendamento.
 */
export async function sendPushToBarbershop(
  barbershopId: string,
  message: PushMessage,
  options: PushSendOptions = {},
): Promise<PushSendResult> {
  const result: PushSendResult = { sent: 0, failed: 0, removed: 0, skipped: false };
  try {
    if (!configure()) return { ...result, skipped: true };

    const subscriptions = await prisma.pushSubscription.findMany({
      where: {
        barbershopId,
        ...(options.excludeUserId ? { userId: { not: options.excludeUserId } } : {}),
      },
    });
    if (!subscriptions.length) return result;

    const payload = JSON.stringify({
      ...message,
      title: truncate(message.title, MAX_TITLE),
      body: truncate(message.body, MAX_BODY),
    });
    const requestOptions = {
      TTL: options.ttlSeconds ?? DEFAULT_TTL_SECONDS,
      urgency: options.urgency ?? "normal",
    } as const;

    const deliveredIds: string[] = [];
    const goneIds: string[] = [];

    for (let i = 0; i < subscriptions.length; i += SEND_CONCURRENCY) {
      const batch = subscriptions.slice(i, i + SEND_CONCURRENCY);
      const settled = await Promise.allSettled(
        batch.map((item) =>
          webpush.sendNotification(
            { endpoint: item.endpoint, keys: { p256dh: item.p256dh, auth: item.auth } },
            payload,
            requestOptions,
          ),
        ),
      );
      settled.forEach((outcome, index) => {
        const item = batch[index];
        if (outcome.status === "fulfilled") {
          deliveredIds.push(item.id);
          return;
        }
        const status = statusOf(outcome.reason);
        // 404/410: o aparelho cancelou/expirou a assinatura — remove para não tentar de novo.
        if (status === 404 || status === 410) goneIds.push(item.id);
        else logger.warn({ status, subscriptionId: item.id }, "Falha ao enviar push");
        result.failed += 1;
      });
    }

    result.sent = deliveredIds.length;
    result.removed = goneIds.length;

    if (deliveredIds.length) {
      await prisma.pushSubscription
        .updateMany({ where: { id: { in: deliveredIds } }, data: { lastUsedAt: new Date() } })
        .catch(() => undefined);
    }
    if (goneIds.length) {
      await prisma.pushSubscription.deleteMany({ where: { id: { in: goneIds } } }).catch(() => undefined);
    }
    return result;
  } catch (error) {
    logger.error({ err: error, barbershopId }, "Erro inesperado no envio de push");
    return { ...result, skipped: true };
  }
}