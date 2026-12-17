import { runWithCorrelationId } from "@/shared/utils/correlationContext";

const configuredLimit = Number(process.env.WORKER_TOTAL_CONCURRENCY || 4);
const limit = Number.isInteger(configuredLimit) && configuredLimit > 0
  ? Math.min(configuredLimit, 50)
  : 4;
let running = 0;
const waiting: Array<() => void> = [];

/** Compartilha as vagas entre todos os consumidores BullMQ deste processo. */
export async function runWorkerJob<T>(correlationId: string, task: () => Promise<T>): Promise<T> {
  if (running >= limit) {
    await new Promise<void>((resolve) => waiting.push(resolve));
  } else {
    running++;
  }

  try {
    return await runWithCorrelationId(correlationId, task);
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}
