import { runWithCorrelationId } from "@/shared/utils/correlationContext";
import { getModuleLogger } from "@/shared/utils/logger";

const logger = getModuleLogger("queue:concurrency");

const configuredLimit = Number(process.env.WORKER_TOTAL_CONCURRENCY || 4);
const limit = Number.isInteger(configuredLimit) && configuredLimit > 0
  ? Math.min(configuredLimit, 50)
  : 4;
let running = 0;
const waiting: Array<() => void> = [];

/** Compartilha as vagas entre todos os consumidores BullMQ deste processo. */
export async function runWorkerJob<T>(correlationId: string, task: () => Promise<T>): Promise<T> {
  logger.info({ correlationId, running, waiting: waiting.length, limit }, "DIAG entrou");
  if (running >= limit) {
    await new Promise<void>((resolve) => waiting.push(resolve));
  } else {
    running++;
  }

  logger.info({ correlationId, running }, "DIAG pegou vaga");
  const inicio = Date.now();

  // Só avisa: interromper a tarefa poderia duplicar um envio.
  const slow = setTimeout(() => {
    logger.warn({ correlationId, running, waiting: waiting.length }, "Tarefa da fila presa há mais de 60s");
  }, 60_000);
  slow.unref?.();

  try {
    return await runWithCorrelationId(correlationId, task);
  } finally {
    clearTimeout(slow);
    logger.info({ correlationId, ms: Date.now() - inicio }, "DIAG terminou");
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}
