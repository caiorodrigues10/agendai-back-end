import cron from "node-cron";
import { env } from "@/config/env";
import { getRedisConnection } from "@/shared/infra/queue/redisConnection";
import { spMinuteKey, withCronLock } from "@/shared/infra/redis/cronLock";
import { withCronCorrelation } from "@/shared/utils/correlationContext";
import { runOwnerAlerts } from "@/modules/whatsappOwnerBot/ownerAlerts";
import { runOwnerTips } from "@/modules/whatsappOwnerBot/ownerTips";
import { runOwnerBotPushes } from "@/modules/whatsappOwnerBot/ownerBotPush";
import { runTeamReminders } from "@/modules/whatsappOwnerBot/teamReminder";
import { runWeeklyAgendas } from "@/modules/whatsappOwnerBot/weeklyAgenda";

type CronLogger = {
  info: (obj: object | string, msg?: string) => void;
  error: (obj: object | string, msg?: string) => void;
  warn?: (obj: object | string, msg?: string) => void;
};

/**
 * Push proativo do assistente (briefing de manhã, resumo de noite).
 * Sobe a cada poucos minutos (agenda configurável por env); a hora real é a do
 * fuso do salão e a deduplicação diária (lastBriefingAt/lastSummaryAt) torna a
 * varredura inócua.
 */
export function scheduleOwnerBotPush(log: CronLogger): void {
  try {
    const schedule = env.cronSchedules.ownerBotPush;
    cron.schedule(
      schedule,
      withCronCorrelation("owner-bot-push", async () => {
        try {
          const now = new Date();
          const scheduledKey = spMinuteKey(now);

          await withCronLock(
            getRedisConnection(),
            { jobName: "owner-bot-push", scheduledKey, ttlMs: 90_000 },
            async () => {
              const report = await runOwnerBotPushes();
              if (report.briefing > 0 || report.summary > 0) {
                log.info(report, "Pushes do assistente processados");
              }
              const team = await runTeamReminders(now);
              if (team > 0) log.info({ team }, "Avisos de atendimento enviados à equipe");
              const alerts = await runOwnerAlerts(now);
              if (alerts > 0) log.info({ alerts }, "Alertas enviados aos donos");
              const weekly = await runWeeklyAgendas(now);
              if (weekly > 0) log.info({ weekly }, "Agendas da semana enviadas");
              const tips = await runOwnerTips(now);
              if (tips > 0) log.info({ tips }, "Dicas enviadas aos donos");
            }
          );
        } catch (err) {
          log.error({ err }, "Falha ao rodar cron de push do assistente");
        }
      }),
      { timezone: "America/Sao_Paulo" }
    );
    log.info({ schedule }, "Cron de push do assistente agendado");
  } catch (err) {
    log.error?.({ err }, "Não foi possível agendar cron de push do assistente");
  }
}