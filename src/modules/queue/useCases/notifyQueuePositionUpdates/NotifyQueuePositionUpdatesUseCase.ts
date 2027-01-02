import { inject, injectable } from "tsyringe";
import { IQueueRepository } from "@/modules/queue/repositories/IQueueRepository";
import { IBarbershopRepository } from "@/modules/barbershops/repositories/IBarbershopRepository";
import { enqueueWhatsApp } from "@/shared/infra/queue";
import { getModuleLogger } from "@/shared/utils/logger";
import { projectLine, queueAreaKey, sameQueue } from "@/modules/queue/utils/queueArea";
import { isPlaceholderWhatsApp } from "@/modules/queue/utils/queueDuplicate";

const logger = getModuleLogger('queue:notify');

/**
 * Mensagem ao chamar o cliente (cadeira) — mesmo texto da posição 1.
 * `shopLabel` é o nome do salão sem aspas; sem nome a frase sai sem o local
 * (nada de inventar "a barbearia" num negócio que pode ser oficina ou clínica).
 */
export function buildQueueCalledMessage(customerName: string, shopLabel: string): string {
  return (
    `Chegou sua vez, ${customerName}! 🎉\n\n` +
    `Você é o próximo a ser atendido${shopLabel ? ` na *${shopLabel}*` : ""}. ` +
    `Pode se aproximar do balcão/recepção.\n\nAté já! 💈`
  );
}

/** Confirmação para o cliente ao entrar na fila (não é “chegou sua vez”). */
export function buildQueueJoinedMessage(
  customerName: string,
  shopLabel: string,
  position: number,
  estimatedWaitMinutes: number
): string {
  if (position <= 1 && estimatedWaitMinutes === 0) {
    return (
      `Olá ${customerName}! Você entrou na fila${shopLabel ? ` da *${shopLabel}*` : ""} e é o próximo.\n\n` +
      `Aguarde ser chamado — avisamos por aqui. 💈`
    );
  }
  return (
    `Olá ${customerName}! Você entrou na fila${shopLabel ? ` da *${shopLabel}*` : ""}.\n\n` +
    `Posição: *${position}ª*\n` +
    (estimatedWaitMinutes > 0 ? `⏱️ Tempo médio estimado: ${estimatedWaitMinutes} min\n\n` : "\n") +
    `Assim que chegar sua vez, avisamos por aqui. 💈`
  );
}

/** Aviso ao cliente quando o staff cancela o lugar na fila. */
export function buildQueueCancelledMessage(customerName: string, shopLabel: string): string {
  return (
    `Olá ${customerName}, seu lugar na fila${shopLabel ? ` da *${shopLabel}*` : ""} foi cancelado.\n\n` +
    `Se quiser voltar, é só entrar de novo pelo link do estabelecimento.`
  );
}

/** Envia WhatsApp de entrada na fila e grava lastNotifiedPosition. */
export async function notifyCustomerJoinedQueue(
  item: {
    id: string;
    barbershopId: string;
    customerName: string;
    whatsapp: string;
    clientId?: string | null;
  },
  queueRepository: IQueueRepository,
  barbershopRepository: IBarbershopRepository
): Promise<void> {
  if (isPlaceholderWhatsApp(item.whatsapp)) return;

  const shop = await barbershopRepository.findById(item.barbershopId);
  const instanceName = process.env.EVOLUTION_INSTANCE_NAME?.trim();
  if (!instanceName) return;

  const everyone = await queueRepository.findWaitingByBarbershop(item.barbershopId);
  const joined = everyone.find((w) => w.id === item.id);
  const waiting = joined ? sameQueue(everyone, joined.serviceArea, shop?.businessSegment) : everyone;
  const index = waiting.findIndex((w) => w.id === item.id);
  const position = index >= 0 ? index + 1 : Math.max(waiting.length, 1);
  const staff = (await queueRepository.findQueueStaff?.(item.barbershopId)) ?? [];
  const { starts } = projectLine(everyone, shop?.businessSegment, staff);
  const estimatedWaitMinutes = starts[everyone.findIndex((w) => w.id === item.id)] ?? 0;

  const shopLabel = shop?.name?.trim() || "";
  await enqueueWhatsApp({
    phone: item.whatsapp,
    message: buildQueueJoinedMessage(
      item.customerName,
      shopLabel,
      position,
      estimatedWaitMinutes
    ),
    instanceName,
    deduplicationKey: `join-customer:${item.id}`,
    notificationType: "QUEUE_JOINED_CLIENT",
    barbershopId: item.barbershopId,
    clientId: item.clientId ?? undefined,
    sourceType: "QUEUE_ITEM",
    sourceId: item.id,
  });
  await queueRepository.markNotifiedPosition(item.id, position);
}

export interface NotifyQueuePositionResult {
  notified: number;
  failed: number;
}

/**
 * Percorre toda a fila WAITING do estabelecimento (ordem joinedAt ASC) e, para
 * cada item cuja posição mudou desde a última notificação (campo
 * `lastNotifiedPosition`), envia uma mensagem de WhatsApp atualizando a posição
 * do cliente. Após o envio bem-sucedido, grava a nova posição em
 * `lastNotifiedPosition`.
 *
 * Mensagem para posição 1 ("chegou a vez"):
 *   Chegou sua vez, {customerName}! 🎉
 *   Você é o próximo a ser atendido na *{barbershopName}* (sem nome, sem o trecho).
 *   Pode se aproximar do balcão/recepção.
 *   Até já! 💈
 *
 * Mensagem para posição > 1 ("atualização"):
 *   📋 Atualização de fila, {customerName}!
 *   Você agora está na posição *{posicao}ª* da fila em *{barbershopName}* (sem nome, sem o trecho).
 *   ⏱️ Tempo médio estimado até seu atendimento: {tempoEstimado} min
 *   Assim que estiver perto, avisamos de novo!
 */
@injectable()
export class NotifyQueuePositionUpdatesUseCase {
  constructor(
    @inject("QueueRepository")
    private queueRepository: IQueueRepository,
    @inject("BarbershopRepository")
    private barbershopRepository: IBarbershopRepository
  ) { }

  async execute(barbershopId: string): Promise<NotifyQueuePositionResult> {
    const waiting = await this.queueRepository.findWaitingByBarbershop(barbershopId);
    if (waiting.length === 0) return { notified: 0, failed: 0 };

    const shop = await this.barbershopRepository.findById(barbershopId);
    const shopLabel = shop?.name?.trim() || "";
    const instanceName = process.env.EVOLUTION_INSTANCE_NAME?.trim();
    if (!instanceName) return { notified: 0, failed: 0 };

    let notified = 0;
    let failed = 0;

    // Posição e espera contam só quem está na mesma fila (modalidade).
    const lines = new Map<string, typeof waiting>();
    for (const entry of waiting) {
      const key = queueAreaKey(entry.serviceArea, shop?.businessSegment);
      lines.set(key, [...(lines.get(key) ?? []), entry]);
    }

    const staff = (await this.queueRepository.findQueueStaff?.(barbershopId)) ?? [];
    const { starts } = projectLine(waiting, shop?.businessSegment, staff);

    for (const item of waiting) {
      const line = lines.get(queueAreaKey(item.serviceArea, shop?.businessSegment))!;
      const i = line.indexOf(item);
      const position = i + 1;
      const lastNotified = item.lastNotifiedPosition ?? null;

      if (lastNotified === position) continue;

      const estimatedWaitMinutes = starts[waiting.indexOf(item)];
      // 1º da própria fila, mas o profissional está com alguém que chegou antes:
      // ainda não é a vez.
      if (position === 1 && estimatedWaitMinutes > 0) continue;

      if (isPlaceholderWhatsApp(item.whatsapp)) {
        await this.queueRepository.markNotifiedPosition(item.id, position);
        continue;
      }

      const message =
        position === 1
          ? this.buildYouAreNextMessage(item.customerName, shopLabel)
          : this.buildPositionUpdateMessage(
            item.customerName,
            shopLabel,
            position,
            estimatedWaitMinutes,
            lastNotified
          );

      const ok = await enqueueWhatsApp({
        phone: item.whatsapp,
        message,
        instanceName,
        // Origem, destino e minuto: trocar de volta também avisa.
        deduplicationKey: `position:${barbershopId}:${item.id}:${lastNotified ?? 0}-${position}:${Math.floor(Date.now() / 60_000)}`,
        notificationType: position === 1 ? "QUEUE_CALLED" : "QUEUE_POSITION",
        barbershopId,
        clientId: item.clientId ?? undefined,
        sourceType: "QUEUE_ITEM",
        sourceId: item.id,
      }).then(() => true).catch((err) => { logger.error({ err }, 'Failed to enqueue WhatsApp position update'); return false; });
      if (ok) {
        await this.queueRepository.markNotifiedPosition(item.id, position);
        notified++;
      } else {
        failed++;
      }
    }

    return { notified, failed };
  }

  private buildYouAreNextMessage(customerName: string, shopLabel: string): string {
    return buildQueueCalledMessage(customerName, shopLabel);
  }

  private buildPositionUpdateMessage(
    customerName: string,
    shopLabel: string,
    position: number,
    estimatedWaitMinutes: number,
    previousPosition: number | null
  ): string {
    const change =
      previousPosition === null
        ? ""
        : position > previousPosition
          ? "Outro cliente passou à sua frente. "
          : "Você avançou na fila! ";
    return (
      `📋 Atualização de fila, ${customerName}!\n\n` +
      `${change}Você agora está na posição *${position}ª* da fila${shopLabel ? ` em *${shopLabel}*` : ""}.\n` +
      (estimatedWaitMinutes > 0 ? `⏱️ Tempo médio estimado até seu atendimento: ${estimatedWaitMinutes} min\n\n` : "\n") +
      `Assim que estiver perto, avisamos de novo!`
    );
  }
}