import cron from "node-cron";
import { getRedisConnection } from "@/shared/infra/queue/redisConnection";
import { spSlotKey, withCronLock } from "@/shared/infra/redis/cronLock";
import { InvoiceUseCases } from "@/modules/invoices/invoiceUseCases";
import { withCronCorrelation } from "@/shared/utils/correlationContext";

type CronLog = {
  info: (obj: unknown, message?: string) => void;
  error: (obj: unknown, message?: string) => void;
  warn?: (obj: unknown, message?: string) => void;
};

/**
 * Rede de segurança do webhook da Notaas: a cada 5 min sincroniza notas ainda "processando"
 * (ou com cancelamento pendente), mesmo que ninguém abra a lista e o webhook tenha se perdido.
 */
export function scheduleInvoiceSync(log: CronLog): void {
  const invoices = new InvoiceUseCases();
  cron.schedule(
    "*/5 * * * *",
    withCronCorrelation("invoice-sync", async () => {
      try {
        await withCronLock(
          getRedisConnection(),
          { jobName: "invoice-sync", scheduledKey: spSlotKey(5), ttlMs: 240_000 },
          async (ctx) => {
            if (!ctx.isLockHeld()) {
              log.warn?.({}, "Lock de cron perdido antes da sincronização de notas — interrompida");
              return;
            }
            const result = await invoices.reconcilePending();
            if (result.updated || result.failed) {
              log.info(result, "Sincronização de notas fiscais concluída");
            }
          }
        );
      } catch (error) {
        log.error({ err: error }, "Falha no job de sincronização de notas fiscais");
      }
    }),
    { timezone: "America/Sao_Paulo" }
  );
}
