import { inject, injectable } from "tsyringe";
import { enqueueWhatsApp } from "@/shared/infra/queue";
import { getNotificationV2Mode } from "@/modules/notifications/services/notificationDeliveryService";
import type { IAppointmentRepository } from "../repositories/IAppointmentRepository";
import type { IBarbershopRepository } from "@/modules/barbershops/repositories/IBarbershopRepository";
import type { IAppointmentResponseDTO } from "../dtos/IAppointmentDTO";
import {
  GetQueueWaitEstimateUseCase,
  type QueueWaitEstimate,
} from "@/modules/queue/useCases/getQueueWaitEstimate/GetQueueWaitEstimateUseCase";

/**
 * Extrai YYYY-MM-DD de um `Date` que representa um **dia calendário** (não um
 * instante). No Prisma, `appointment.date` é armazenado como
 * `2026-07-29T00:00:00.000Z` — o dia 29 de julho, independente do fuso.
 *
 * Não usamos `Intl.DateTimeFormat` aqui porque ele converteria o instante
 * `00:00 UTC` para o fuso local, deslocando o dia (ex.: 28/07 em SP). Extraímos
 * direto do ISO string, que preserva o dia calendário original.
 */
function calendarDateParts(d: Date): { year: number; month: number; day: number } {
  const iso = d.toISOString(); // "2026-07-29T00:00:00.000Z"
  return {
    year: Number(iso.slice(0, 4)),
    month: Number(iso.slice(5, 7)),
    day: Number(iso.slice(8, 10)),
  };
}

/**
 * Constrói o instante absoluto (timestamp) de um horário agendado, interpretando
 * `appt.date` + `appt.time` como horário local de São Paulo (UTC-3 fixo sem DST
 * desde 2013). Retorna um `Date` que o `Date` nativo parsear corretamente.
 *
 * O campo `appt.date` é armazenado como `2026-07-29T00:00:00.000Z` — o dia 29
 * de julho, sem significado de instante. Extraímos ano/mês/dia direto do ISO
 * string (não via `Intl.DateTimeFormat`, que deslocaria o dia) e montamos um
 * ISO com offset `-03:00` explícito.
 */
function scheduledInstant(appt: Pick<IAppointmentResponseDTO, "date" | "time">, now: Date): Date {
  const source = appt.date instanceof Date ? appt.date : new Date(appt.date);
  const { year, month, day } = calendarDateParts(source);
  const [hh, mm] = (appt.time || "00:00").split(":").map((n) => Number(n) || 0);
  // ISO string com offset -03:00 — Date.parse retorna o instante absoluto correto
  const iso = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:00.000-03:00`;
  void now; // mantido para simetria com estimatedAt no caller
  return new Date(iso);
}

/** Formata um `Date` como HH:mm no fuso America/Sao_Paulo. */
function formatSaoPauloTime(d: Date): string {
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
}

/** Rótulos da modalidade do atendimento (usados no lembrete). */
const MODALITY_LABEL: Record<string, string> = {
  IN_PERSON: "presencial",
  VIDEO: "por vídeo",
  PHONE: "por telefone",
};

/**
 * Mensagem principal do lembrete — não menciona fila (a info de fila é enviada
 * como segunda mensagem separada por `buildQueueUpdateMessage`). Exportada para
 * ser testável de forma isolada.
 *
 * Inclui a modalidade e o link da reunião online quando houver. Nunca inclui
 * dados de caso/processo: são internos do escritório.
 */
export function buildReminderMessage(
  appt: IAppointmentResponseDTO,
  _estimate: QueueWaitEstimate,
  _now: Date = new Date()
): string {
  const shopLabel = appt.barbershopName?.trim() || "";
  const serviceLabel = appt.serviceName?.trim() || "atendimento";
  const modalityLabel = MODALITY_LABEL[appt.modality ?? "IN_PERSON"];
  const meetingLink = appt.meetingLink?.trim() || "";

  const modalityLine = modalityLabel === "presencial" ? "" : ` (${modalityLabel})`;
  const meetingLine = meetingLink ? `\n🔗 Link da reunião: ${meetingLink}` : "";

  return (
    `Olá, ${appt.customerName}! 💈\n\n` +
    `Seu horário${shopLabel ? ` na *${shopLabel}*` : ""} está confirmado para hoje às *${appt.time}* (${serviceLabel}${modalityLine}).${meetingLine}\n\n` +
    `Até já!`
  );
}

/**
 * Segunda mensagem (separada), enviada somente quando há fila (peopleAhead > 0).
 * Contém estimativa de fila e previsão de atendimento no fuso de São Paulo.
 * Exportada para ser testável de forma isolada.
 */
export function buildQueueUpdateMessage(
  appt: IAppointmentResponseDTO,
  estimate: QueueWaitEstimate,
  now: Date = new Date()
): string {
  const [hh, mm] = (appt.time || "00:00").split(":").map((n) => Number(n) || 0);
  void hh;
  void mm;

  const scheduledAt = scheduledInstant(appt, now);
  const estimatedAt = new Date(now.getTime() + estimate.estimatedWaitMinutes * 60_000);
  const realAt = new Date(Math.max(scheduledAt.getTime(), estimatedAt.getTime()));
  const horarioFormatado = formatSaoPauloTime(realAt);

  return (
    `📋 Atualização da fila, ${appt.customerName}!\n\n` +
    `Há ${estimate.peopleAhead} pessoa(s) na frente de você.\n` +
    `⏱️ Tempo médio estimado até seu atendimento: ${estimate.estimatedWaitMinutes} min\n` +
    `🕒 Previsão de atendimento: por volta de *${horarioFormatado}*\n\n` +
    `Até já!`
  );
}

export interface ReminderResult {
  sent: number;
  failed: number;
  queueMessagesFailed: number;
}

@injectable()
export class SendAppointmentRemindersUseCase {
  constructor(
    @inject("AppointmentRepository")
    private repo: IAppointmentRepository,
    @inject(GetQueueWaitEstimateUseCase)
    private getQueueWaitEstimate: GetQueueWaitEstimateUseCase,
    @inject("BarbershopRepository")
    private barbershopRepository: IBarbershopRepository
  ) {}

  async execute(): Promise<ReminderResult> {
    const appointments = await this.repo.findConfirmedForReminderToday();
    const now = new Date();
    let sent = 0;
    let failed = 0;
    let queueMessagesFailed = 0;

    // Cache simples de barbearia por barbershopId dentro do batch — evita
    // repetir a query para o segundo envio (mensagem de fila) do mesmo agendamento.
    const shopCache = new Map<string, { evolutionInstanceName?: string | null }>();
    const estimates = new Map<
      string,
      Awaited<ReturnType<GetQueueWaitEstimateUseCase["execute"]>>
    >();

    for (const appt of appointments) {
      try {
        let estimate = estimates.get(appt.barbershopId);
        if (!estimate) {
          estimate = await this.getQueueWaitEstimate.execute(appt.barbershopId);
          estimates.set(appt.barbershopId, estimate);
        }
        const mainMessage = buildReminderMessage(appt, estimate, now);

        let shop = shopCache.get(appt.barbershopId);
        if (!shop) {
          const fetched = await this.barbershopRepository.findById(appt.barbershopId);
          shop = { evolutionInstanceName: fetched?.evolutionInstanceName ?? null };
          shopCache.set(appt.barbershopId, shop);
        }

        const instanceName = shop.evolutionInstanceName?.trim();
        if (!instanceName) {
          failed++;
          continue;
        }

        await enqueueWhatsApp({
          phone: appt.whatsapp,
          message: mainMessage,
          instanceName,
          deduplicationKey: `reminder:${appt.id}`,
          notificationType: "APPOINTMENT_REMINDER",
          barbershopId: appt.barbershopId,
          clientId: appt.clientId ?? undefined,
          sourceType: "APPOINTMENT",
          sourceId: appt.id,
        });
        if (getNotificationV2Mode() !== "active") {
          await this.repo.markReminderSent(appt.id);
        }
        sent++;

        if (estimate.peopleAhead > 0) {
          try {
            const queueMsg = buildQueueUpdateMessage(appt, estimate, now);
            await enqueueWhatsApp({
              phone: appt.whatsapp,
              message: queueMsg,
              instanceName,
              deduplicationKey: `reminder-queue:${appt.id}`,
              notificationType: "APPOINTMENT_QUEUE_UPDATE",
              barbershopId: appt.barbershopId,
              clientId: appt.clientId ?? undefined,
              sourceType: "APPOINTMENT",
              sourceId: appt.id,
            });
          } catch {
            queueMessagesFailed++;
          }
        }
      } catch {
        // Um agendamento com problema (ex.: dado inesperado) não pode abortar
        // o processamento dos demais do dia; contabiliza como falha e segue.
        failed++;
      }
    }

    return { sent, failed, queueMessagesFailed };
  }
}
