/**
 * Cron de limpeza das IMAGENS DE REFERÊNCIA (LGPD).
 *
 * Roda de hora em hora e remove:
 *  · **órfãs** — enviadas mas nunca anexadas (TTL: 24 h por padrão);
 *  · **canceladas** — anexadas a agendamentos cancelados (remoção na hora);
 *  · **retidas** — concluídas há N dias (N = `REFERENCE_IMAGES_RETENTION_DAYS`,
 *    padrão 90).
 *
 * Idempotente: o lock distribuído + o `CronRun` impedem execuções
 * concorrentes/repetidas; o storage trata 404 como OK e a linha fica
 * `DELETED` (rastro). Falha na remoção NÃO marca a linha → a próxima
 * execução tenta de novo.
 */
import cron from "node-cron";
import { getRedisConnection } from "@/shared/infra/queue/redisConnection";
import { spSlotKey, withCronLock } from "@/shared/infra/redis/cronLock";
import { withCronCorrelation } from "@/shared/utils/correlationContext";
import { getModuleLogger } from "@/shared/utils/logger";
import { container } from "tsyringe";
import { CleanupReferenceImagesUseCase } from "@/modules/appointments/referenceImages/useCases/CleanupReferenceImagesUseCase";

const logger = getModuleLogger("cron:reference-images-cleanup");

/** Executa a limpeza (exportado para os testes). */
export async function cleanupReferenceImages(): Promise<{
  orphansDeleted: number;
  cancelledDeleted: number;
  retentionDeleted: number;
  failed: number;
}> {
  const useCase = container.resolve(CleanupReferenceImagesUseCase);
  return useCase.execute(new Date());
}

/** Agenda o cron horário de limpeza. */
export function scheduleReferenceImagesCleanup(log?: {
  info: (obj: unknown, msg?: string) => void;
  error: (err: unknown, msg?: string) => void;
}): void {
  const sink = log ?? logger;
  try {
    cron.schedule(
      "17 * * * *",
      withCronCorrelation("reference-images-cleanup", async () => {
        try {
          const scheduledKey = spSlotKey(60);
          await withCronLock(
            getRedisConnection(),
            { jobName: "reference-images-cleanup", scheduledKey },
            async () => {
              await cleanupReferenceImages();
            },
          );
        } catch (err) {
          sink.error({ err }, "Falha ao rodar limpeza de imagens de referência");
        }
      }),
      { timezone: "America/Sao_Paulo" },
    );
    sink.info("Cron de limpeza de imagens de referência agendado");
  } catch (err) {
    sink.error(
      { err },
      "Não foi possível agendar o cron de limpeza de imagens de referência"
    );
  }
}
