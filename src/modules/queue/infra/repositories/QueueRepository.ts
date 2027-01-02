import { publishRealtime } from "@/shared/services/realtimeService";
import { saveVisitProcedure, type VisitProcedure } from "@/modules/clients/repositories/saveVisitProcedure";
import { prisma, type AppTx } from "@/libs/prismaClient";
import { rlsTransaction } from "@/libs/prismaExtensions";
import { IJoinQueueDTO } from "../../dtos/IJoinQueueDTO";
import { IQueueItemResponseDTO, QueueStatus } from "../../dtos/IQueueItemResponseDTO";
import { IQueueRepository } from "../../repositories/IQueueRepository";
import { isActiveQueueDuplicate } from "../../utils/queueDuplicate";
import { queueAddonTotals } from "../../utils/queueAddons";
import { commissionAmount } from "@/modules/financial/ledger/commissionMath";
import {
  consumePromotionUsages,
  priceAppointment,
} from "@/modules/pricingEngine/appointmentPricing";
import { recordLedgerEntry } from "@/modules/financial/ledger/financialLedger";

type PrismaQueueStatus = "WAITING" | "IN_CHAIR" | "COMPLETED" | "CANCELLED";

/** Teto da listagem: a rota aceita status=all (histórico COMPLETED + CANCELLED) sem paginação. */
const LIST_LIMIT = 500;

function toDTO(s: PrismaQueueStatus): QueueStatus {
  return s.toLowerCase() as QueueStatus;
}

function toPrisma(s: string): PrismaQueueStatus {
  return s.toUpperCase() as PrismaQueueStatus;
}

export class QueueRepository implements IQueueRepository {
  async findActiveDuplicate(
    barbershopId: string,
    customerId: string,
    whatsappDigits: string,
    customerName: string
  ): Promise<IQueueItemResponseDTO | null> {
    const items = await prisma.queueItem.findMany({
      where: {
        barbershopId,
        status: { in: ["WAITING", "IN_CHAIR"] },
        archivedAt: null,
      },
      include: { service: true },
    });

    const duplicate = items.find((i) =>
      isActiveQueueDuplicate(i, { customerId, whatsappDigits, customerName })
    );

    return duplicate ? this.mapToDTO(duplicate) : null;
  }

  async create(data: IJoinQueueDTO): Promise<IQueueItemResponseDTO> {
    const item = await prisma.queueItem.create({
      data: {
        barbershopId: data.barbershopId,
        serviceId: data.serviceId,
        customerId: data.customerId,
        customerName: data.customerName,
        whatsapp: data.whatsapp,
        addedByStaff: data.addedByStaff ?? false,
        responsibleQueueItemId: data.responsibleQueueItemId ?? null,
        activeIdentityKey: data.activeIdentityKey ?? null,
        petId: data.petId ?? null,
        petName: data.petName ?? null,
        ...(data.addons?.length ? { addons: data.addons.map((addon) => ({ ...addon })) } : {}),
        status: "WAITING",
      },
      include: {
        service: true,
        responsibleQueueItem: { select: { customerName: true, customerId: true } },
      },
    });
    return this.mapToDTO(item);
  }

  async list(
    barbershopId?: string,
    options?: {
      statuses?: readonly ("WAITING" | "IN_CHAIR" | "COMPLETED" | "CANCELLED")[];
      historyPage?: number;
    }
  ): Promise<IQueueItemResponseDTO[]> {
    const statuses = options?.statuses ?? (["WAITING", "IN_CHAIR"] as const);
    const items = await prisma.queueItem.findMany({
      where: {
        ...(barbershopId ? { barbershopId } : {}),
        status: { in: [...statuses] },
        // Vistas operacionais/histórico do painel escondem arquivados
        // ("remover da visualização"); relatórios financeiros leem o ledger.
        archivedAt: null,
      },
      // Busca na ordem desc para capturar os mais recentes e devolve asc (contrato do frontend).
      orderBy: [{ joinedAt: "desc" }, { id: "desc" }],
      take: options?.historyPage ? 100 : LIST_LIMIT,
      ...(options?.historyPage ? { skip: (options.historyPage - 1) * 100 } : {}),
      include: {
        service: { select: { name: true, avgTimeMinutes: true } },
        responsibleQueueItem: { select: { customerName: true, customerId: true } },
      },
    });
    return items.reverse().map((i) => this.mapToDTO(i));
  }

  async findById(id: string): Promise<IQueueItemResponseDTO | null> {
    const item = await prisma.queueItem.findUnique({
      where: { id },
      include: {
        service: true,
        responsibleQueueItem: { select: { customerName: true, customerId: true } },
      },
    });
    return item ? this.mapToDTO(item) : null;
  }

  async updateStatus(
    id: string,
    status: string,
    details?: { completedBy?: string; finalPrice?: number; paymentMethod?: string; joinedAt?: Date }
  ): Promise<IQueueItemResponseDTO> {
    const prismaStatus = toPrisma(status);
    const data: Record<string, unknown> = { status: prismaStatus };

    if (prismaStatus === "IN_CHAIR") {
      data.calledAt = new Date();
    }

    if (prismaStatus === "COMPLETED") {
      data.completedAt = new Date();
      if (details?.completedBy) data.completedBy = details.completedBy;
      if (details?.finalPrice != null) data.finalPrice = details.finalPrice;
      if (details?.paymentMethod) data.paymentMethod = details.paymentMethod;
    }

    if (prismaStatus === "WAITING" && details?.joinedAt) {
      data.joinedAt = details.joinedAt;
    }

    const item = await prisma.queueItem.update({
      where: { id },
      data,
      include: {
        service: true,
        responsibleQueueItem: { select: { customerName: true, customerId: true } },
      },
    });
    return this.mapToDTO(item);
  }

  async assignClient(id: string, clientId: string): Promise<void> {
    await prisma.queueItem.update({ where: { id }, data: { clientId } });
  }

  async completeWithCommissions(
    id: string,
    details: {
      procedure?: VisitProcedure;
      clientId?: string | null;
      completedBy?: string;
      finalPrice: number;
      paymentMethod?: string;
      splits: Array<{ professionalId: string; percentage: number }>;
      /** Cupom informado na conclusão (opcional). */
      couponCode?: string | null;
      fiado?: {
        customerName: string;
        whatsapp: string;
        clientId: string | null;
        description: string;
        createdById: string;
      } | null;
    }
  ): Promise<{ item: IQueueItemResponseDTO; createdFiadoId: string | null }> {
    let createdFiadoId: string | null = null;
    await rlsTransaction(async (tx: AppTx) => {
      const queueItem = await tx.queueItem.findUnique({
        where: { id },
        select: {
          barbershopId: true,
          serviceId: true,
          clientId: true,
          customerName: true,
          appointmentId: true,
          addons: true,
          appointment: { select: { clientPackageId: true } },
        },
      });
      if (!queueItem) throw new Error("QUEUE_ITEM_NOT_FOUND");
      const completedAt = new Date();
      const clientId = queueItem.clientId ?? details.clientId ?? details.fiado?.clientId ?? null;

      // ─── Preço (servidor) ────────────────────────────────────────────────
      // Na fila não há combo (QueueItem é de serviço único). As promoções de
      // serviço/categoria são aplicadas na conclusão, com o preço recalculado
      // pelo servidor — o `finalPrice` do cliente é ignorado quando há
      // promoção. O consumo do limite é atômico (lock + updateMany).
      let finalPrice = details.finalPrice;
      try {
        const pricing = await priceAppointment(tx, {
          barbershopId: queueItem.barbershopId,
          serviceId: queueItem.serviceId,
          couponCode: details.couponCode ?? null,
          date: "",
          time: "",
          at: completedAt,
          staffId: details.splits[0]?.professionalId ?? details.completedBy ?? null,
          clientId: queueItem.clientId,
          channel: "OWNER",
        });
        if (pricing.result.appliedPromotions.length > 0) {
          // A promoção é só do serviço; os adicionais entram por cima.
          finalPrice = pricing.result.total + queueAddonTotals(queueItem.addons).price;
          await consumePromotionUsages(tx, {
            barbershopId: queueItem.barbershopId,
            appointmentId: null,
            clientId: queueItem.clientId,
            pricing,
          });
        }
      } catch {
        // Falha no cálculo não bloqueia a conclusão — o preço enviado pelo
        // profissional é mantido (sem promoção).
      }

      const updated = await tx.queueItem.updateMany({
        where: { id, status: "IN_CHAIR" },
        data: {
          status: "COMPLETED",
          clientId,
          completedAt,
          ...(details.completedBy ? { completedBy: details.completedBy } : {}),
          finalPrice,
          ...(details.paymentMethod ? { paymentMethod: details.paymentMethod } : {}),
        },
      });
      if (updated.count !== 1) {
        throw new Error("QUEUE_ITEM_ALREADY_COMPLETED");
      }
      // Quem fez check-in: o horário da agenda encerra junto, na mesma transação.
      if (queueItem.appointmentId) {
        await tx.appointment.updateMany({
          where: {
            id: queueItem.appointmentId,
            barbershopId: queueItem.barbershopId,
            status: { in: ["CONFIRMED", "CHECKED_IN"] },
          },
          data: {
            status: "COMPLETED",
            finalPrice,
            completedAt,
            ...(details.paymentMethod ? { paymentMethod: details.paymentMethod } : {}),
            ...(details.completedBy ? { completedBy: details.completedBy } : {}),
          },
        });
      }
      await saveVisitProcedure(tx, {
        barbershopId: queueItem.barbershopId, clientId, occurredAt: completedAt, queueItemId: id,
      }, details.procedure, Boolean(details.fiado));
      if (clientId) {
        await tx.salonClient.updateMany({
          where: { id: clientId, barbershopId: queueItem.barbershopId, OR: [{ lastVisitAt: null }, { lastVisitAt: { lt: completedAt } }] },
          data: { lastVisitAt: completedAt },
        });
      }
      if (details.splits.length > 0) {
        await tx.commissionEntry.createMany({
          data: details.splits.map((split) => ({
            barbershopId: queueItem.barbershopId,
            queueItemId: id,
            serviceId: queueItem.serviceId,
            professionalId: split.professionalId,
            percentage: split.percentage,
            amount: commissionAmount(finalPrice, split.percentage),
          })),
          skipDuplicates: true,
        });
      }

      // Sessão paga por pacote não gera receita nova nem fiado (já foi paga na compra).
      const packageSession = Boolean(queueItem.appointment?.clientPackageId);
      if (!packageSession && finalPrice > 0) {
        await recordLedgerEntry(tx, {
          barbershopId: queueItem.barbershopId,
          kind: "SERVICE_SALE",
          amount: finalPrice,
          paymentMethod: details.paymentMethod,
          sourceType: "QUEUE_ITEM",
          sourceId: id,
          occurredAt: completedAt,
          professionalId: details.splits[0]?.professionalId ?? details.completedBy ?? null,
          clientId,
          description: queueItem.customerName
            ? `Atendimento na fila: ${queueItem.customerName}`
            : "Atendimento na fila",
          createdBy:
            details.completedBy ?? details.splits[0]?.professionalId ?? queueItem.barbershopId,
        });
      }

      // O fiado NÃO é entrada de caixa — só o pagamento dele entra (FIADO_PAYMENT).
      // Mesmo padrão da agenda: o título nasce dentro da transação da conclusão.
      if (details.fiado && !packageSession && finalPrice > 0) {
        const fiado = await tx.fiado.create({
          data: {
            barbershopId: queueItem.barbershopId,
            customerName: details.fiado.customerName,
            whatsapp: details.fiado.whatsapp,
            clientId,
            description: details.fiado.description,
            originalAmount: finalPrice,
            paidAmount: 0,
            status: "PENDING",
            notes: `Gerado automaticamente ao finalizar o atendimento da fila (${id}).`,
            createdById: details.fiado.createdById,
            origin: "SERVICE_COMPLETION",
          },
          select: { id: true },
        });
        createdFiadoId = fiado.id;
      }
    }).catch((error: unknown) => {
      if (error instanceof Error && error.message === "QUEUE_ITEM_ALREADY_COMPLETED") {
        throw new Error("QUEUE_ITEM_ALREADY_COMPLETED");
      }
      throw error;
    });
    const item = (await this.findById(id)) as IQueueItemResponseDTO;
    publishRealtime(item.barbershopId, "appointments:changed");
    return { item, createdFiadoId };
  }

  async archive(
    id: string,
    details: { archivedBy: string; reason?: string | null }
  ): Promise<void> {
    await prisma.queueItem.update({
      where: { id },
      data: {
        archivedAt: new Date(),
        archivedBy: details.archivedBy,
        archiveReason: details.reason ?? null,
      },
    });
  }

  /** @deprecated Exclusão física destrói comissões/ledger ancorados (CASCADE). Use archive(). */
  async delete(id: string): Promise<void> {
    await prisma.queueItem.delete({ where: { id } });
  }

  async countCompleted(barbershopId?: string): Promise<number> {
    return prisma.queueItem.count({
      where: {
        status: "COMPLETED",
        ...(barbershopId ? { barbershopId } : {}),
      },
    });
  }

  async findActiveInLine(barbershopId: string): Promise<IQueueItemResponseDTO[]> {
    const items = await prisma.queueItem.findMany({
      where: { barbershopId, status: { in: ["WAITING", "IN_CHAIR"] }, archivedAt: null },
      orderBy: [{ joinedAt: "asc" }, { id: "asc" }],
      include: {
        service: true,
        responsibleQueueItem: { select: { customerName: true, customerId: true } },
      },
    });
    return items.map((i) => this.mapToDTO(i));
  }

  async findWaitingByBarbershop(barbershopId: string): Promise<IQueueItemResponseDTO[]> {
    const items = await prisma.queueItem.findMany({
      where: { barbershopId, status: "WAITING", archivedAt: null },
      orderBy: [{ joinedAt: "asc" }, { id: "asc" }],
      include: {
        service: true,
        responsibleQueueItem: { select: { customerName: true, customerId: true } },
      },
    });
    return items.map((i) => this.mapToDTO(i));
  }

  async findQueueStaff(barbershopId: string) {
    return prisma.user.findMany({
      where: { barbershopId, active: true, role: { in: ["OWNER", "EMPLOYEE"] } },
      select: { id: true, serviceAreas: true, role: true },
      orderBy: { id: "asc" },
    });
  }

  async markNotifiedPosition(id: string, position: number): Promise<void> {
    await prisma.queueItem.update({
      where: { id },
      data: { lastNotifiedPosition: position },
    });
  }

  private mapToDTO(item: any): IQueueItemResponseDTO {
    const addons = queueAddonTotals(item.addons);
    const serviceName: string | null = item.service?.name ?? null;
    const avgTime: number | null = item.service?.avgTimeMinutes ?? null;
    return {
      id: item.id,
      barbershopId: item.barbershopId,
      serviceId: item.serviceId,
      customerId: item.customerId,
      clientId: item.clientId ?? null,
      customerName: item.customerName,
      whatsapp: item.whatsapp,
      joinedAt: item.joinedAt instanceof Date ? item.joinedAt.getTime() : Number(item.joinedAt),
      calledAt: item.calledAt instanceof Date ? item.calledAt.getTime() : (item.calledAt ?? null),
      status: toDTO(item.status),
      estimatedStartAt:
        item.estimatedStartAt instanceof Date
          ? item.estimatedStartAt.getTime()
          : (item.estimatedStartAt ?? null),
      lastNotifiedPosition: item.lastNotifiedPosition ?? null,
      addedByStaff: item.addedByStaff,
      responsibleQueueItemId: item.responsibleQueueItemId ?? null,
      responsibleName: item.responsibleQueueItem?.customerName ?? null,
      responsibleCustomerId: item.responsibleQueueItem?.customerId ?? null,
      completedAt:
        item.completedAt instanceof Date ? item.completedAt.getTime() : (item.completedAt ?? null),
      completedBy: item.completedBy ?? null,
      finalPrice: item.finalPrice ?? null,
      paymentMethod: item.paymentMethod ?? null,
      petId: item.petId ?? null,
      petName: item.petName ?? null,
      serviceName: serviceName && [serviceName, ...addons.names].join(" + "),
      addonNames: addons.names,
      addonsTotal: addons.price,
      addonsMinutes: addons.minutes,
      serviceArea: item.service?.area ?? null,
      serviceAvgTimeMinutes: avgTime === null ? null : avgTime + addons.minutes,
    };
  }
}
