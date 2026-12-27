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
import { setHealth } from "./health";
import { lastSentId } from "./recentSends";

const logger = getModuleLogger("outreach:recovery");
const DAY_MS = 86_400_000;
const MAX_BACK_MS = 7 * DAY_MS;
const SLICE_MS = 6 * 3_600_000;
/** Tempo para o webhook entregar antes de considerarmos a mensagem perdida. */
const GRACE_MS = 2 * 60_000;
const OVERLAP_MS = 10 * 60_000;

const seenKey = (id: string) => `outreach:inbound-seen:${id}`;
const cursorKey = (instance: string) => `outreach:recovery-cursor:${instance}`;

/** true = ninguém tratou esta mensagem ainda (e ela fica reservada). */
async function claim(id: string): Promise<boolean> {
  return Boolean(await getRedisConnection().set(seenKey(id), "1", "EX", 8 * 86_400, "NX"));
}

/** O webhook chama depois de processar, para a recuperação não repetir. */
export async function markInboundSeen(messageId: string): Promise<void> {
  if (process.env.VITEST) return;
  await claim(messageId).catch(() => false);
}

/** A Evolution está guardando as mensagens? Confere com um envio nosso recente. */
async function checkStorage(channel: string | undefined, whatsapp: IOutreachWhatsAppProvider, now: number): Promise<void> {
  const id = await lastSentId(channel, new Date(now - DAY_MS), new Date(now - GRACE_MS));
  if (!id) return; // sem envio recente não há como conferir
  const stored = await whatsapp.hasStoredMessage?.(id, channel);
  if (stored === undefined) return;
  const problem = stored === true ? null : stored === false
    ? "A Evolution não está guardando as mensagens: respostas perdidas não serão recuperadas. Ligue DATABASE_SAVE_DATA_NEW_MESSAGE=true."
    : "Não deu para consultar as mensagens na Evolution: a recuperação de respostas está parada.";
  if (await setHealth("recovery", channel, problem)) await reportError("evolution", problem!);
}

/** Trata as mensagens de um período. false = algo falhou e o período precisa ser refeito. */
async function replay(channel: string | undefined, instanceName: string, records: unknown[], now: number) {
  const messages = records
    .map((data) => parseEvolutionWebhook({ instance: instanceName, data }))
    .flatMap((event) => (event.type === "INBOUND_MESSAGE" && event.text.trim() ? [event] : []))
    .sort((a, b) => (a.sentAt ?? 0) - (b.sentAt ?? 0));
  // Quem pediu para sair não recebe a resposta de um "quero" anterior.
  const leaving = new Set(messages.filter((m) => isOptOutText(m.text)).map((m) => m.phone));

  let recovered = 0;
  let ok = true;
  for (const message of messages) {
    if (leaving.has(message.phone) && !isOptOutText(message.text)) continue;
    if (!(await claim(message.messageId))) continue;
    try {
      // Resposta automática com mais de um dia de atraso soa estranha: fica para uma pessoa.
      const late = Boolean(message.sentAt && now - message.sentAt > DAY_MS);
      const result = await container
        .resolve(HandleOutreachInboundUseCase)
        .execute({ instanceName, phone: message.phone, text: message.text, noFollowUp: late });
      if (result.action === "ignored") continue;
      recovered++;
      const optOut = result.action !== "replied";
      logger.info({ action: result.action, instanceName }, "Resposta perdida recuperada");
      await recordAttempt({
        kind: "recovered", category: channel ?? "global", phone: message.phone,
        status: optOut ? "OPTOUT" : "REPLY",
        ...(late && !optOut ? { error: "Respondeu há mais de 24 h e não recebeu resposta automática. Responda pelo celular." } : {}),
      });
    } catch (err) {
      ok = false;
      await getRedisConnection().del(seenKey(message.messageId));
      await reportError(classify(err, "webhook"), err);
    }
  }
  return { recovered, ok };
}

async function recoverNumber(channel: string | undefined, now: number): Promise<number> {
  const instanceName = await instanceNameFor(channel);
  const whatsapp = container.resolve<IOutreachWhatsAppProvider>("OutreachWhatsAppProvider");
  if (!instanceName || (await whatsapp.getInstanceStatus(channel)).state !== "open") return 0;
  await checkStorage(channel, whatsapp, now);

  const redis = getRedisConnection();
  const to = now - GRACE_MS;
  const cursor = Number(await redis.get(cursorKey(instanceName)));
  // Primeira vez: começa daqui, para não reprocessar conversas antigas.
  if (!cursor) {
    await redis.set(cursorKey(instanceName), String(to));
    return 0;
  }
  if (cursor < now - MAX_BACK_MS) {
    await reportError("webhook", "Parada de mais de 7 dias: confira no celular as respostas anteriores a esse período");
  }

  let total = 0;
  for (let from = Math.max(cursor - OVERLAP_MS, now - MAX_BACK_MS); from < to; from += SLICE_MS) {
    const end = Math.min(from + SLICE_MS, to);
    const found = await whatsapp.findMessages?.(new Date(from), new Date(end), channel);
    if (!found) break;
    const { recovered, ok } = await replay(channel, instanceName, found.records, now);
    total += recovered;
    if (found.truncated) await reportError("webhook", "Mensagens demais para recuperar de uma vez; confira o celular");
    // Com falha, o ponto não avança e a próxima passada tenta de novo.
    if (!ok) break;
    await redis.set(cursorKey(instanceName), String(end));
  }
  return total;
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
