/**
 * Fila BullMQ da divulgação da plataforma.
 *
 * Existe UM job por campanha (jobId = outreach-<campaignId>). Esse job se
 * reagenda sozinho (moveToDelayed) a cada envio, com intervalo aleatório —
 * assim só há um "relógio" por campanha, sem jobs duplicados, e pausar é só
 * deixar o job terminar.
 */
import { Queue } from "bullmq";
import { getRedisConnection } from "./redisConnection";
import { getCorrelationId } from "@/shared/utils/correlationContext";

import { OUTREACH_QUEUE_NAME, type OutreachJobData } from "./outreachContract";
export { OUTREACH_QUEUE_NAME, type OutreachJobData } from "./outreachContract";

let _queue: Queue<OutreachJobData> | null = null;

function getQueue(): Queue<OutreachJobData> {
  if (!_queue) {
    _queue = new Queue<OutreachJobData>(OUTREACH_QUEUE_NAME, {
      connection: getRedisConnection(),
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: "exponential", delay: 30_000 },
        removeOnComplete: { age: 3_600 },
        removeOnFail: { age: 7 * 86_400 },
      },
    });
  }
  return _queue;
}

export const outreachQueue = new Proxy({} as Queue<OutreachJobData>, {
  get(_t, prop, receiver) {
    const q = getQueue();
    const value = Reflect.get(q, prop, receiver);
    return typeof value === "function" ? value.bind(q) : value;
  },
});

export function outreachJobId(campaignId: string): string {
  return `outreach-${campaignId}`;
}

/** Liga o "relógio" da campanha. Chamado de novo, é no-op enquanto o job existir. */
export async function enqueueOutreachCampaign(campaignId: string, delayMs = 0): Promise<void> {
  if (process.env.VITEST) return;
  const { ensureOutreachWorker } = await import("./outreachWorker");
  await ensureOutreachWorker();
  const jobId = outreachJobId(campaignId);

  // O BullMQ IGNORA `add` quando o jobId já existe (job ativo, aguardando,
  // atrasado ou concluído). O job anterior da campanha pode ter CONCLUÍDO
  // quando ela foi pausada (o tick devolve "done") e continua ocupando o id
  // por removeOnComplete.age — sem liberar o id, o "retomar" religaria a
  // campanha sem relógio nenhum (nada seria enviado por até 1 hora).
  for (let attempt = 0; attempt < 3; attempt++) {
    const existing = await getQueue().getJob(jobId);
    if (!existing) break;
    const state = await existing.getState();
    if (state === "completed" || state === "failed") {
      await existing.remove();
      break;
    }
    if (state === "active") {
      // O tick em curso termina em instantes: reavalia o estado do job.
      await new Promise((resolve) => setTimeout(resolve, 300));
      continue;
    }
    // "waiting"/"delayed": já existe um relógio vivo para esta campanha.
    return;
  }

  await getQueue().add(
    "outreach-tick",
    { campaignId, correlationId: getCorrelationId() },
    { jobId, delay: delayMs }
  );
}

/** Remove o job da campanha (cancelamento). Ignora job ativo/inexistente. */
export async function removeOutreachCampaignJob(campaignId: string): Promise<void> {
  if (process.env.VITEST) return;
  try {
    const job = await getQueue().getJob(outreachJobId(campaignId));
    if (job) await job.remove();
  } catch {
    // job ativo não pode ser removido; o próprio tick encerra ao ver CANCELED
  }
}

/** Adianta o próximo envio de uma campanha que está esperando. */
export async function promoteOutreachCampaignJob(campaignId: string): Promise<void> {
  if (process.env.VITEST) return;
  try {
    const job = await getQueue().getJob(outreachJobId(campaignId));
    if (job && (await job.getState()) === "delayed") await job.promote();
  } catch {
    // o job pode ter mudado de estado; ele segue no horário já marcado
  }
}
