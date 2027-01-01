/**
 * Não dá para prever banimento nem saber se alguém bloqueou. O que dá para ver é
 * muita mensagem sem chegar; nesse caso as campanhas do número param.
 */
import { getRedisConnection } from "@/shared/infra/queue/redisConnection";
import { reportError } from "./errorLog";
import { setHealth } from "./health";
import { listOwnNumbers, sendScope } from "./outreachNumbers";
import { categoryWhere } from "./outreachScope";
import { recentSends } from "./recentSends";

const db = async () => (await import("@/libs/prismaClient")).prisma;
const HOUR_MS = 3_600_000;
const MIN_SENDS = 10;
const BAD_RATIO = 0.5;

async function checkNumber(channel: string | undefined, now: number): Promise<void> {
  // Só conta o que já teve 1 h para chegar.
  const sends = await recentSends(channel, new Date(now - 24 * HOUR_MS), new Date(now - HOUR_MS));
  const missing = sends.filter((s) => !s.delivered).length;
  if (sends.length < MIN_SENDS || missing / sends.length < BAD_RATIO) {
    await setHealth("risk", channel, null);
    return;
  }
  const message = `${missing} de ${sends.length} mensagens das últimas 24 h não têm confirmação de entrega. Pode ser bloqueio do número ou falha no aviso da Evolution. Confira no celular antes de retomar.`;
  if (await setHealth("risk", channel, message)) await reportError("fila", message);

  // Pausa no máximo a cada 2h15: 15 min parado e 2 h enviando antes de conferir de novo.
  const first = await getRedisConnection().set(`outreach:risk-paused:${channel || "main"}`, "1", "EX", 135 * 60, "NX");
  if (!first) return;
  await (await db()).outreachCampaign.updateMany({
    where: { status: "RUNNING", ...categoryWhere(await sendScope(channel ?? "global")) },
    data: { status: "PAUSED", pauseReason: "Muitas mensagens sem confirmação de entrega: volta sozinha em 15 min" },
  });
}

export async function guardDeliveryRisk(now = Date.now()): Promise<void> {
  for (const channel of [undefined, ...(await listOwnNumbers())]) await checkNumber(channel, now);
}
