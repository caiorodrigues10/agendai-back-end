import cron from "node-cron";
import { container } from "tsyringe";
import { SendAppointmentRemindersUseCase } from "@/modules/appointments/useCases/appointmentUseCases";
import { getRedisConnection } from "@/shared/infra/queue/redisConnection";
import { spMinuteKey, withCronLock } from "@/shared/infra/redis/cronLock";
import { withCronCorrelation } from "@/shared/utils/correlationContext";

type CronLogger = {
  info: (obj: object | string, msg?: string) => void;
  error: (obj: object | string, msg?: string) => void;
  warn?: (obj: object | string, msg?: string) => void;
};

/**
 * Agenda os lembretes de agendamento via WhatsApp (America/Sao_Paulo).
 * - A cada 30 min das 08:00 às 20:30: lembretes do dia ainda não enviados,
 *   o que recupera falhas e quedas do servidor.
 * - A partir das 18:00: também o lembrete de véspera.
 * - Erros só são logados; nunca derrubam o processo.
 *
 */
export function scheduleAppointmentReminders(log: CronLogger): void {
  try {
    cron.schedule(
      "*/30 8-20 * * *",
      withCronCorrelation("appointment-reminders", async () => {
        try {
          const scheduledKey = spMinuteKey(new Date());
          await withCronLock(
            getRedisConnection(),
            { jobName: "appointment-reminders", scheduledKey },
            async () => {
              const useCase = container.resolve(SendAppointmentRemindersUseCase);
              const result = await useCase.execute("today");
              log.info(result, "Lembretes de agendamento do dia enviados");
              const hour = Number(scheduledKey.split("-")[3]);
              if (hour >= 18) {
                const eve = await useCase.execute("tomorrow");
                log.info(eve, "Lembretes de véspera enviados");
              }
            }
          );
        } catch (err) {
          log.error(
            { err },
            "Falha ao rodar cron de lembretes de agendamento"
          );
        }
      }),
      { timezone: "America/Sao_Paulo" }
    );
    log.info(
      { schedule: "*/30 8-20 * * *", timezone: "America/Sao_Paulo" },
      "Cron de lembretes de agendamento agendado"
    );
  } catch (err) {
    log.error?.({ err }, "Não foi possível agendar cron de lembretes");
  }
}
