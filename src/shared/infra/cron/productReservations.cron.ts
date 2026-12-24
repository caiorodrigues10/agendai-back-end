import cron from "node-cron";
import { processReservationDeadlines } from "@/modules/productReservations/reservationLifecycle";
import { getRedisConnection } from "@/shared/infra/queue/redisConnection";
import { spMinuteKey, withCronLock } from "@/shared/infra/redis/cronLock";
import { withCronCorrelation } from "@/shared/utils/correlationContext";

type CronLogger = {
  info: (obj: object | string, msg?: string) => void;
  error: (obj: object | string, msg?: string) => void;
};

/** Lembretes e vencimento de reservas, a cada 30 min em horário comercial. */
export function scheduleProductReservationDeadlines(log: CronLogger): void {
  const run = async () => {
    try {
      await withCronLock(
        getRedisConnection(),
        { jobName: "product-reservations", scheduledKey: spMinuteKey(new Date()) },
        async () => {
          log.info(await processReservationDeadlines(), "Prazos de reservas processados");
        }
      );
    } catch (err) {
      log.error({ err }, "Falha ao processar prazos de reservas");
    }
  };

  try {
    cron.schedule("*/30 8-20 * * *", withCronCorrelation("product-reservations", run), {
      timezone: "America/Sao_Paulo",
    });
  } catch (err) {
    log.error({ err }, "Não foi possível agendar o cron de reservas");
  }
}
