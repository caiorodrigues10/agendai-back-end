import { inject, injectable } from "tsyringe";
import { AppError } from "@/shared/errors/AppError";
import { IQueueRepository } from "../../repositories/IQueueRepository";
import { IQueueItemResponseDTO } from "../../dtos/IQueueItemResponseDTO";
import { IBarbershopRepository } from "@/modules/barbershops/repositories/IBarbershopRepository";
import { IServiceRepository } from "@/modules/services/repositories/IServiceRepository";
import { IUserRepository } from "@/modules/users/repositories/IUserRepository";
import { ICommissionRepository } from "@/modules/commissions/repositories/ICommissionRepository";
import { NotifyQueuePositionUpdatesUseCase, buildQueueCalledMessage, buildQueueCancelledMessage } from "../notifyQueuePositionUpdates/NotifyQueuePositionUpdatesUseCase";
import { assertQueueStatusTransition, assertQueueTenantAccess, parseQueueStatus, type QueueRequestingUser } from "../../utils/queueAccess";
import { computeInsertJoinedAt } from "../../utils/computeInsertJoinedAt";
import { isPlaceholderWhatsApp } from "../../utils/queueDuplicate";
import { enqueueWhatsApp } from "@/shared/infra/queue";
import { ISalonClientRepository } from "@/modules/clients/repositories/ISalonClientRepository";
import { IProcedureRecordRepository } from "@/modules/clients/repositories/ProcedureRecordRepository";
import { publishRealtime } from "@/shared/services/realtimeService";
import { recordFiadoCreated, recordQueueCompletion } from "@/modules/crm/services/crmLedger";
import { ProductCatalogUseCase } from "@/modules/products/useCases/productUseCases";
import type { z } from "zod";
import type { retailSalePayloadSchema } from "@/modules/products/schemas/productSchemas";
import { ReviewInvitationService } from "@/modules/reputation/reviewInvitationService";

type CommissionSplit = { professionalId: string; percentage: number };
type RetailSalePayload = z.infer<typeof retailSalePayloadSchema>;
type ProcedureInput = { title: string; formula?: string; details?: string; serviceName?: string; professionalName?: string };

type UpdateQueueItemDetails = {
  completedBy?: string;
  finalPrice?: number;
  paymentMethod?: string;
  insertAt?: number;
  commissionSplits?: CommissionSplit[];
  /** Cupom (promoção por código) aplicado na conclusão. */
  couponCode?: string | null;
  retailSale?: RetailSalePayload;
  procedure?: ProcedureInput;
};

/**
 * Resposta do PATCH /queue/:id. `alreadyCompleted: true` marca a repetição
 * idempotente de uma conclusão já confirmada (duplo clique, retry de rede) —
 * o frontend atualiza a tela sem tratar como erro.
 */
export type UpdateQueueItemResult = IQueueItemResponseDTO & { alreadyCompleted?: boolean };

@injectable()
export class UpdateQueueItemUseCase {
  constructor(
    @inject("QueueRepository") private queueRepository: IQueueRepository,
    @inject(NotifyQueuePositionUpdatesUseCase) private notifyQueuePositionUpdates: NotifyQueuePositionUpdatesUseCase,
    @inject("BarbershopRepository") private barbershopRepository: IBarbershopRepository,
    @inject("SalonClientRepository") private salonClients?: ISalonClientRepository,
    @inject("ServiceRepository") private serviceRepository?: IServiceRepository,
    @inject("UserRepository") private userRepository?: IUserRepository,
    @inject("CommissionRepository") private commissionRepository?: ICommissionRepository,
    @inject(ProductCatalogUseCase) private productCatalog?: ProductCatalogUseCase,
    @inject("ProcedureRecordRepository") private procedureRepository?: IProcedureRecordRepository,
  ) { }

  async execute(
    id: string,
    statusRaw: string,
    requestingUser: QueueRequestingUser,
    details?: UpdateQueueItemDetails,
  ): Promise<UpdateQueueItemResult> {
    const item = await this.queueRepository.findById(id);
    if (!item) throw new AppError("Item de fila nao encontrado", 404);
    assertQueueTenantAccess(item.barbershopId, requestingUser);
    const nextStatus = parseQueueStatus(statusRaw);

    // Repetição de uma conclusão já confirmada: responde 200 com o estado
    // atual e nunca gera segunda comissão/fiado/venda (o anexo de venda usa
    // a chave idempotente `queue:${id}`, dedupe no InventoryEngine).
    if (item.status === "completed" && nextStatus === "completed") {
      if (details?.retailSale) await this.attachRetailSale(item, requestingUser, details.retailSale);
      publishRealtime(item.barbershopId, "queue:changed");
      return { ...item, alreadyCompleted: true };
    }

    assertQueueStatusTransition(item.status, nextStatus);
    const service = nextStatus === "completed"
      ? await this.serviceRepository?.findById(item.serviceId, item.barbershopId)
      : null;
    const completionPrice = details?.finalPrice ?? service?.price ?? item.finalPrice ?? 0;
    const isFiadoCompletion = nextStatus === "completed" && details?.paymentMethod === "fiado";
    if (isFiadoCompletion && completionPrice <= 0) {
      throw new AppError("Informe um valor maior que zero para registrar o fiado", 400);
    }

    let commissionSplits = details?.commissionSplits;
    if (nextStatus === "completed" && commissionSplits === undefined) {
      const expected = service?.commissionPercent ?? 0;
      if (expected > 0) commissionSplits = [{ professionalId: requestingUser.id, percentage: expected }];
    }
    if (nextStatus === "completed" && commissionSplits) {
      const expected = service?.commissionPercent ?? 0;
      const total = commissionSplits.reduce((sum, split) => sum + split.percentage, 0);
      if (Math.abs(total - expected) > 0.01) throw new AppError(`A divisao deve totalizar ${expected}% de comissao`, 400);
      const ids = commissionSplits.map((split) => split.professionalId);
      if (new Set(ids).size !== ids.length) throw new AppError("Cada profissional so pode aparecer uma vez na divisao", 400);
      const professionals = await this.userRepository?.listActiveByBarbershop(item.barbershopId, ids) ?? [];
      if (professionals.length !== ids.length) throw new AppError("Um dos profissionais nao pertence a este salao", 400);
      if (completionPrice < 0) throw new AppError("Informe o valor final recebido para calcular a comissao", 400);
      if (await this.commissionRepository?.hasEntriesForQueueItem(item.id)) throw new AppError("Este atendimento ja possui comissao lancada", 409);
    }

    let joinedAt: Date | undefined;
    if (nextStatus === "waiting") {
      const waiting = (await this.queueRepository.findWaitingByBarbershop(item.barbershopId)).filter((w) => w.id !== id);
      joinedAt = computeInsertJoinedAt(waiting.map((w) => w.joinedAt), details?.insertAt ?? waiting.length);
    }

    let updated: IQueueItemResponseDTO;
    let createdFiadoId: string | null = null;
    if (nextStatus === "completed") {
      // Resolve o cliente do fiado ANTES da transação; a gravação financeira
      // inteira (status + comissões + ledger + título fiado) é atômica.
      let fiadoClientId = item.clientId ?? null;
      if (isFiadoCompletion && !fiadoClientId) {
        const client = await this.resolveClient(item);
        fiadoClientId = client?.id ?? null;
      }
      try {
        const result = await this.queueRepository.completeWithCommissions(id, {
          completedBy: details?.completedBy ?? requestingUser.id,
          finalPrice: completionPrice,
          paymentMethod: details?.paymentMethod,
          splits: commissionSplits ?? [],
          couponCode: details?.couponCode ?? null,
          fiado: isFiadoCompletion
            ? {
              customerName: item.customerName,
              whatsapp: item.whatsapp,
              clientId: fiadoClientId,
              description: item.serviceName || "Atendimento na fila",
              createdById: details?.completedBy || requestingUser.id,
            }
            : null,
        });
        updated = result.item;
        createdFiadoId = result.createdFiadoId;
      } catch (error) {
        // Corrida: outra requisição concluiu entre o findById e a transação —
        // equivale à repetição e responde o estado já confirmado.
        if (error instanceof Error && error.message === "QUEUE_ITEM_ALREADY_COMPLETED") {
          const current = await this.queueRepository.findById(id);
          if (current && current.status === "completed") {
            publishRealtime(item.barbershopId, "queue:changed");
            return { ...current, alreadyCompleted: true };
          }
          throw new AppError("Este atendimento ja foi finalizado", 409);
        }
        throw error;
      }
    } else {
      updated = await this.queueRepository.updateStatus(id, nextStatus, {
        ...details,
        joinedAt,
      });
    }

    // Pós-commit: efeitos recuperáveis de melhor esforço — falha aqui é
    // registrada/logada e nunca desfaz a conclusão financeira já confirmada.
    if (nextStatus === "completed" || nextStatus === "waiting") {
      try {
        const client = await this.resolveClient(item);
        if (client) await this.queueRepository.assignClient(updated.id, client.id);
      } catch { /* CRM nao bloqueia */ }
    }
    if (nextStatus === "completed") {
      try {
        if (createdFiadoId) await recordFiadoCreated(createdFiadoId);
        await recordQueueCompletion(updated.id);
      } catch { /* CRM nao bloqueia a conclusao */ }
    }
    if (nextStatus === "completed" && details?.procedure) {
      try {
        let clientId = item.clientId ?? null;
        if (!clientId) {
          const client = await this.resolveClient(item);
          clientId = client?.id ?? null;
        }
        if (clientId && this.procedureRepository) {
          await this.procedureRepository.create({
            barbershopId: item.barbershopId,
            clientId,
            professionalName: details.procedure.professionalName || "Profissional",
            title: details.procedure.title,
            formula: details.procedure.formula,
            details: details.procedure.details,
            serviceName: details.procedure.serviceName ?? item.serviceName ?? null,
            queueItemId: item.id,
          });
        }
      } catch { /* procedure nao bloqueia */ }
    }
    if (nextStatus === "completed" && details?.retailSale) {
      // D1 (decisão): venda pós-commit, como na agenda. A baixa de estoque é
      // transacional dentro da própria venda; falha aqui devolve erro ao front,
      // que reenvia só a venda — o `queue:${id}` dedupa a repetição.
      await this.attachRetailSale(updated, requestingUser, details.retailSale);
    }
    if (nextStatus === "completed") {
      try {
        await new ReviewInvitationService().createForQueueItem(updated.id);
      } catch { /* avaliacao nao bloqueia conclusao */ }
    }
    const shouldNotifyCustomer = !isPlaceholderWhatsApp(item.whatsapp) && ((item.status === "waiting" && nextStatus === "in_chair") || nextStatus === "cancelled");
    if (shouldNotifyCustomer) {
      try {
        const shop = await this.barbershopRepository.findById(item.barbershopId);
        const instanceName = shop?.evolutionInstanceName?.trim();
        if (instanceName) {
          const called = item.status === "waiting" && nextStatus === "in_chair";
          await enqueueWhatsApp({
            phone: item.whatsapp,
            message: called
              ? buildQueueCalledMessage(item.customerName, shop?.name?.trim() || "")
              : buildQueueCancelledMessage(item.customerName, shop?.name?.trim() || ""),
            instanceName,
            deduplicationKey: called ? `call:${item.id}` : `cancel:${item.id}`,
            notificationType: called ? "QUEUE_CALLED" : "QUEUE_CANCELED",
            barbershopId: item.barbershopId,
            clientId: item.clientId ?? undefined,
            sourceType: "QUEUE_ITEM",
            sourceId: item.id,
          });
        }
      } catch { /* notificacao nao bloqueia */ }
    }
    try { await this.notifyQueuePositionUpdates.execute(item.barbershopId); } catch { /* notificacao nao bloqueia */ }
    publishRealtime(item.barbershopId, "queue:changed");
    return updated;
  }

  /** Dependente já vinculado mantém o cadastro do responsável. */
  private async resolveClient(
    item: Pick<IQueueItemResponseDTO, "barbershopId" | "clientId" | "customerName" | "whatsapp" | "responsibleQueueItemId">
  ): Promise<{ id: string } | null | undefined> {
    if (item.responsibleQueueItemId && item.clientId) return { id: item.clientId };
    return this.salonClients?.upsertFromVisit(item.barbershopId, item.customerName, item.whatsapp);
  }

  private async attachRetailSale(
    item: { id: string; barbershopId: string; clientId?: string | null; customerName: string; whatsapp: string },
    requestingUser: QueueRequestingUser,
    retailSale: RetailSalePayload,
  ) {
    if (!this.productCatalog) return;
    let clientId = retailSale.clientId ?? item.clientId ?? null;
    if (!clientId && (retailSale.paymentMethod === "fiado" || item.customerName)) {
      try {
        const client = await this.resolveClient(item);
        clientId = client?.id ?? clientId;
        if (clientId) await this.queueRepository.assignClient(item.id, clientId);
      } catch { /* CRM nao bloqueia a venda */ }
    }
    await this.productCatalog.createSale(item.barbershopId, requestingUser, {
      paymentMethod: retailSale.paymentMethod,
      items: retailSale.items,
      discount: retailSale.discount,
      clientId,
      queueItemId: item.id,
      idempotencyKey: retailSale.idempotencyKey ?? `queue:${item.id}`,
      customerName: item.customerName,
      whatsapp: item.whatsapp,
    });
  }
}