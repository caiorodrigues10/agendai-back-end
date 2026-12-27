/**
 * Recupera "quero" e "SAIR" que não chegaram pelo webhook, perguntando à Evolution
 * o que foi recebido. Requer DATABASE_SAVE_DATA_NEW_MESSAGE=true na Evolution.
 */
import { container } from "tsyringe";
import type { IOutreachWhatsAppProvider } from "@/shared/container/providers/OutreachWhatsAppProvider/IOutreachWhatsAppProvider";
import { getRedisConnection } from "@/shared/infra/queue/redisConnection";
import { parseEvolutionWebhook } from "@/shared/services/evolutionWebhook";
import { getModuleLogger } from "@/shared/utils/logger";
import { HandleOutreachInboundUseCase } from "../useCases/HandleOutreachInboundUseCase";
import { recordAttempt } from "./attemptLog";
import { classify, reportError } from "./errorLog";
import { instanceNameFor, listOwnNumbers } from "./outreachNumbers";
import { isOptOutText } from "./outreachText";

const logger = getModuleLogger("outreach:recovery");
const DAY_MS = 86_400_000;
/** Tempo para o webhook entregar antes de considerarmos a mensagem perdida. */
const GRACE_MS = 2 * 60_000;
const OVERLAP_MS = 10 * 60_000;

const seenKey = (id: string) => `outreach:inbound-seen:${id}`;
const cursorKey = (instance: string) => `outreach:recovery-cursor:${instance}`;

/** true = ninguém tratou esta mensagem ainda (e ela fica reservada). */
async function claim(id: string): Promise<boolean> {
  return Boolean(await getRedisConnection().set(seenKey(id), "1", "EX", 2 * 86_400, "NX"));
}

/** O webhook chama depois de processar, para a recuperação não repetir. */
export async function markInboundSeen(messageId: string): Promise<void> {
  if (process.env.VITEST) return;
  await claim(messageId).catch(() => false);
}

async function recoverNumber(channel: string | undefined, now: number): Promise<number> {
  const instanceName = await instanceNameFor(channel);
  const whatsapp = container.resolve<IOutreachWhatsAppProvider>("OutreachWhatsAppProvider");
  if (!instanceName || (await whatsapp.getInstanceStatus(channel)).state !== "open") return 0;

  const redis = getRedisConnection();
  const to = now - GRACE_MS;
  const cursor = Number(await redis.get(cursorKey(instanceName)));
  // Primeira vez: começa daqui, para não reprocessar conversas antigas.
  if (!cursor) {
    await redis.set(cursorKey(instanceName), String(to));
    return 0;
  }
  const from = Math.max(cursor - OVERLAP_MS, now - DAY_MS);
  const found = await whatsapp.findMessages?.(new Date(from), new Date(to), channel);
  if (!found) return 0;

  const messages = found.records
    .map((data) => parseEvolutionWebhook({ instance: instanceName, data }))
    .flatMap((event) => (event.type === "INBOUND_MESSAGE" && event.text.trim() ? [event] : []))
    .sort((a, b) => (a.sentAt ?? 0) - (b.sentAt ?? 0));
  // Quem pediu para sair não recebe a resposta de um "quero" anterior.
  const leaving = new Set(messages.filter((m) => isOptOutText(m.text)).map((m) => m.phone));

  let recovered = 0;
  let failed = false;
  for (const message of messages) {
    if (leaving.has(message.phone) && !isOptOutText(message.text)) continue;
    if (!(await claim(message.messageId))) continue;
    try {
      const result = await container
        .resolve(HandleOutreachInboundUseCase)
        .execute({ instanceName, phone: message.phone, text: message.text });
      if (result.action === "ignored") continue;
      recovered++;
      const optOut = result.action !== "replied";
      logger.info({ action: result.action, instanceName }, "Resposta perdida recuperada");
      await recordAttempt({
        kind: "recovered", category: channel ?? "global", phone: message.phone,
        status: optOut ? "OPTOUT" : "REPLY",
      });
    } catch (err) {
      failed = true;
      await redis.del(seenKey(message.messageId));
      await reportError(classify(err, "webhook"), err);
    }
  }
  if (found.truncated) await reportError("webhook", "Mensagens demais para recuperar de uma vez; confira o celular");
  // Com falha, o ponto não avança e a próxima passada tenta de novo.
  if (!failed) await redis.set(cursorKey(instanceName), String(to));
  return recovered;
}

export async function recoverLostReplies(now = Date.now()): Promise<number> {
  let total = 0;
  for (const channel of [undefined, ...(await listOwnNumbers())]) {
    try {
      total += await recoverNumber(channel, now);
    } catch (err) {
      await reportError(classify(err, "webhook"), err);
    }
  }
  return total;
}
