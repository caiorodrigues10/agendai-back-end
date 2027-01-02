import { reminderKey } from "../services/reminderSchedule";
import { buildLocationBlock } from "../services/locationBlock";
import { getClientChangePolicy } from "../services/clientChangePolicy";
import { buildManageLinkBlock, withStaffName } from "../services/manageLinkBlock";
import { inject, injectable } from "tsyringe";
import { hasOwnerBotAccess } from "@/modules/whatsappOwnerBot/ownerBotSubscription";
import { enqueueWhatsApp } from "@/shared/infra/queue";
import { openExtraNumbers, pickNumberForClient } from "@/shared/services/platformNumbers";
import { getPlatformNumberStatus } from "@/shared/services/platformConnection";
import type { IAppointmentRepository } from "../repositories/IAppointmentRepository";
import type { IBarbershopRepository } from "@/modules/barbershops/repositories/IBarbershopRepository";
import type { IAppointmentResponseDTO } from "../dtos/IAppointmentDTO";
import {
  getShopTimezone,
  shopDateKey,
  shopDateTimeInstant,
} from "@/modules/financial/ledger/shopTime";
import { DEFAULT_SHOP_TIMEZONE } from "@/shared/utils/dateUtils";
import {
  GetQueueWaitEstimateUseCase,
  estimateForArea,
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
function scheduledInstant(
  appt: Pick<IAppointmentResponseDTO, "date" | "time">,
  _now: Date,
  timezone: string = DEFAULT_SHOP_TIMEZONE
): Date {
  const source = appt.date instanceof Date ? appt.date : new Date(appt.date);
  const { year, month, day } = calendarDateParts(source);
  const pad = (n: number) => String(n).padStart(2, "0");
  const ymd = `${year}-${pad(month)}-${pad(day)}`;
  return shopDateTimeInstant(ymd, appt.time || "00:00", timezone) ?? new Date(`${ymd}T00:00:00.000Z`);
}

/** Formata um `Date` como HH:mm no fuso informado. */
function formatShopTime(d: Date, timezone: string): string {
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: timezone,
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
  _now: Date = new Date(),
  extras = ""
): string {
  const shopLabel = appt.barbershopName?.trim() || "";
  const serviceLabel = withStaffName(appt.serviceName?.trim() || "atendimento", appt.staffName);
  const modalityLabel = MODALITY_LABEL[appt.modality ?? "IN_PERSON"];
  const meetingLink = appt.meetingLink?.trim() || "";

  const modalityLine = modalityLabel === "presencial" ? "" : ` (${modalityLabel})`;
  const meetingLine = meetingLink ? `\n🔗 Link da reunião: ${meetingLink}` : "";

  return (
    `Olá, ${appt.customerName}! 💈\n\n` +
    `Seu horário${shopLabel ? ` na *${shopLabel}*` : ""} está confirmado para hoje às *${appt.time}* (${serviceLabel}${modalityLine}).${meetingLine}${extras}\n\n` +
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
  now: Date = new Date(),
  timezone: string = DEFAULT_SHOP_TIMEZONE
): string {
  const [hh, mm] = (appt.time || "00:00").split(":").map((n) => Number(n) || 0);
  void hh;
  void mm;

  const scheduledAt = scheduledInstant(appt, now, timezone);
  const estimatedAt = new Date(now.getTime() + estimate.estimatedWaitMinutes * 60_000);
  const realAt = new Date(Math.max(scheduledAt.getTime(), estimatedAt.getTime()));
  const horarioFormatado = formatShopTime(realAt, timezone);

  return (
    `📋 Atualização da fila, ${appt.customerName}!\n\n` +
    `Há ${estimate.peopleAhead} pessoa(s) na frente de você.\n` +
    `⏱️ Tempo médio estimado até seu atendimento: ${estimate.estimatedWaitMinutes} min\n` +
    `🕒 Previsão de atendimento: por volta de *${horarioFormatado}*\n\n` +
    `Até já!`
  );
}

/** Lembrete de véspera. */
export function buildEveReminderMessage(
  appt: IAppointmentResponseDTO,
  extras = ""
): string {
  const shopLabel = appt.barbershopName?.trim() || "";
  const serviceLabel = withStaffName(appt.serviceName?.trim() || "atendimento", appt.staffName);
  const day = new Date(appt.date).toISOString().slice(0, 10);
  return (
    `Olá, ${appt.customerName}! 💈\n\n` +
    `Lembrete: seu horário${shopLabel ? ` na *${shopLabel}*` : ""} é amanhã (${day.slice(8, 10)}/${day.slice(5, 7)}) às *${appt.time}* (${serviceLabel}).${extras}\n\n` +
    `Se não puder vir, avise o salão.`
  );
}

/** Quem acabou de agendar já recebeu a confirmação; o lembrete espera. */
const FRESH_BOOKING_MS = 2 * 60 * 60_000;

export type ReminderDay = "today" | "tomorrow";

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

  async execute(when: ReminderDay = "today"): Promise<ReminderResult> {
    const eve = when === "tomorrow";
    const appointments = eve
      ? await this.repo.findConfirmedForReminderTomorrow()
      : await this.repo.findConfirmedForReminderToday();
    const now = new Date();
    let sent = 0;
    let failed = 0;
    let queueMessagesFailed = 0;

    // Cache simples de barbearia por barbershopId dentro do batch — evita
    // repetir a query para o segundo envio (mensagem de fila) do mesmo agendamento.
    const shopCache = new Map<
      string,
      { evolutionInstanceName?: string | null; segment?: string | null; timezone: string; location: string }
    >();
    const estimates = new Map<
      string,
      Awaited<ReturnType<GetQueueWaitEstimateUseCase["execute"]>>
    >();

    const access = new Map<string, boolean>();
    // Consultados uma vez por rodada, só quando há lembrete a enviar.
    let extraNumbers: Promise<string[]> | undefined;

    for (const appt of appointments) {
      try {
        // Plano vencido não manda lembrete. Falha na consulta não segura o envio.
        let allowed = access.get(appt.barbershopId);
        if (allowed === undefined) {
          allowed = await hasOwnerBotAccess(appt.barbershopId).catch(() => true);
          access.set(appt.barbershopId, allowed);
        }
        if (!allowed) continue;

        let estimate = estimates.get(appt.barbershopId);
        if (!estimate) {
          estimate = await this.getQueueWaitEstimate.execute(appt.barbershopId);
          estimates.set(appt.barbershopId, estimate);
        }
        let shop = shopCache.get(appt.barbershopId);
        if (!shop) {
          const [fetched, timezone] = await Promise.all([
            this.barbershopRepository.findById(appt.barbershopId),
            getShopTimezone(appt.barbershopId),
          ]);
          shop = {
            evolutionInstanceName: fetched?.evolutionInstanceName ?? null,
            segment: fetched?.businessSegment ?? null,
            timezone,
            location: buildLocationBlock(fetched?.address, fetched?.city),
          };
          shopCache.set(appt.barbershopId, shop);
        }

        const areaEstimate = estimateForArea(estimate, appt.serviceArea, shop.segment);

        // "Hoje" no fuso DESTE salão (a janela do repositório é larga).
        const apptSource = appt.date instanceof Date ? appt.date : new Date(appt.date);
        const { year, month, day } = calendarDateParts(apptSource);
        const pad = (n: number) => String(n).padStart(2, "0");
        const apptDay = `${year}-${pad(month)}-${pad(day)}`;
        const targetDay = eve ? new Date(now.getTime() + 86_400_000) : now;
        if (apptDay !== shopDateKey(targetDay, shop.timezone)) {
          continue;
        }
        // O cron repete ao longo do dia: não lembrar horário que já passou.
        if (scheduledInstant(appt, now, shop.timezone).getTime() <= now.getTime()) {
          continue;
        }
        if (appt.createdAt && now.getTime() - new Date(appt.createdAt).getTime() < FRESH_BOOKING_MS) {
          continue;
        }

        extraNumbers ??= openExtraNumbers(
          async (name) => (await getPlatformNumberStatus(name)).state === "open"
        );
        // Com números extras conectados, o lembrete sai por eles; sem nenhum, pelo principal.
        const instanceName =
          pickNumberForClient(appt.whatsapp, await extraNumbers) ??
          process.env.EVOLUTION_INSTANCE_NAME?.trim();
        if (!instanceName) {
          failed++;
          continue;
        }

        // Só atendimento presencial leva o endereço do salão.
        const location = (appt.modality ?? "IN_PERSON") === "IN_PERSON" ? shop.location : "";
        const extras = location + buildManageLinkBlock(appt, await getClientChangePolicy(appt.barbershopId));
        const result = await enqueueWhatsApp({
          phone: appt.whatsapp,
          message: eve
            ? buildEveReminderMessage(appt, extras)
            : buildReminderMessage(appt, areaEstimate, now, extras),
          instanceName,
          deduplicationKey: reminderKey(eve ? "reminder-eve" : "reminder", appt),
          notificationType: "APPOINTMENT_REMINDER",
          barbershopId: appt.barbershopId,
          clientId: appt.clientId ?? undefined,
          sourceType: "APPOINTMENT",
          sourceId: appt.id,
        });
        if (result?.status === "SKIPPED") {
          failed++;
          continue;
        }
        // reminderSentAt é marcado pelo worker SOMENTE após o provedor
        // confirmar o envio — nunca no enfileiramento.
        sent++;

        if (!eve && areaEstimate.peopleAhead > 0) {
          try {
            const queueMsg = buildQueueUpdateMessage(appt, areaEstimate, now, shop.timezone);
            await enqueueWhatsApp({
              phone: appt.whatsapp,
              message: queueMsg,
              instanceName,
              deduplicationKey: reminderKey("reminder-queue", appt),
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
