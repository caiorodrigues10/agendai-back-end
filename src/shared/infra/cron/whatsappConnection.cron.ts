import cron from "node-cron";
import {
  checkPlatformConnection,
  checkShopConnections,
} from "@/modules/whatsappConnection/connectionMonitor";
import { getRedisConnection } from "@/shared/infra/queue/redisConnection";
import { spMinuteKey, withCronLock } from "@/shared/infra/redis/cronLock";
import { withCronCorrelation } from "@/shared/utils/correlationContext";

type CronLogger = {
  info: (obj: object | string, msg?: string) => void;
  error: (obj: object | string, msg?: string) => void;
};

/** Confere a cada 5 minutos se o robô e os salões continuam conectados. */
export function scheduleWhatsAppConnectionMonitor(log: CronLogger): void {
  cron.schedule(
    "*/5 * * * *",
    withCronCorrelation("whatsapp-connection", async () => {
      try {
        const now = new Date();
        await withCronLock(
          getRedisConnection(),
          { jobName: "whatsapp-connection", scheduledKey: spMinuteKey(now), ttlMs: 240_000 },
          async () => {
            await checkPlatformConnection(now);
            const alerted = await checkShopConnections(now);
            if (alerted > 0) log.info({ alerted }, "Salões avisados de WhatsApp desconectado");
          }
        );
      } catch (err) {
        log.error({ err }, "Falha ao verificar as conexões do WhatsApp");
      }
    }),
    { timezone: "America/Sao_Paulo" }
  );
}
