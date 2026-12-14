import cron from "node-cron";
import { env } from "@/config/env";
import { getRedisConnection } from "@/shared/infra/queue/redisConnection";
import { spMinuteKey, withCronLock } from "@/shared/infra/redis/cronLock";
import { withCronCorrelation } from "@/shared/utils/correlationContext";
import { DepositUseCases } from "../depositUseCases";

type CronLogger = {
  info: (obj: object | string, msg?: string) => void;
  error: (obj: object | string, msg?: string) => void;
};

export function scheduleDepositExpiration(log: CronLogger): void {
  try {
    const schedule = env.cronSchedules.depositExpiration;
    cron.schedule(
      schedule,
      withCronCorrelation("deposit-expiration", async () => {
        try {
          const now = new Date();
          const scheduledKey = spMinuteKey(now);

          await withCronLock(
            getRedisConnection(),
            { jobName: "deposit-expiration", scheduledKey, ttlMs: 90_000 },
            async () => {
              const useCases = new DepositUseCases();
              const result = await useCases.runDepositExpiration();
              if (result.expired > 0) {
                log.info(result, "Deposit expiration job completed");
              }
            }
          );
        } catch (err) {
          log.error({ err }, "Failed to run deposit expiration job");
        }
      }),
      { timezone: "America/Sao_Paulo" }
    );
    log.info({ schedule }, "Deposit expiration cron scheduled");
  } catch (err) {
    log.error?.({ err }, "Failed to schedule deposit expiration cron");
  }
}