import { cancellationContextRepository } from "@/modules/subscriptions/infra/persistence/cancellationContextRepository";

import { computePlanEconomics } from "../../utils/planEconomics";
import { AppError } from "@/shared/errors/AppError";
import { getProratedRefundInfo } from "@/modules/payments/services/proratedRefundService";

export interface CancellationContextResult {
  hasUsage: boolean;
  usageDays: number;
  appointmentsTotal: number;
  appointmentsCompleted: number;
  queueCompleted: number;
  postsPublished: number;
  revenue: number;
  uniqueCustomers: number;
  savingsSoFar: number;
  yearlySavingsPerYear: number;
  currentBillingCycle: "MONTHLY" | "YEARLY" | null;
  planName: string | null;
  /** Há período pago não utilizado → reembolso proporcional automático disponível. */
  proratedRefundAvailable: boolean;
  /** Provedor do pagamento aprovado (ABACATEPAY exige chave PIX para devolução). */
  refundProvider: "ABACATEPAY" | "MERCADOPAGO" | "ASAAS" | null;
}

function emptyContext(): CancellationContextResult {
  return {
    hasUsage: false,
    usageDays: 0,
    appointmentsTotal: 0,
    appointmentsCompleted: 0,
    queueCompleted: 0,
    postsPublished: 0,
    revenue: 0,
    uniqueCustomers: 0,
    savingsSoFar: 0,
    yearlySavingsPerYear: 0,
    currentBillingCycle: null,
    planName: null,
    proratedRefundAvailable: false,
    refundProvider: null,
  };
}

export class CancellationContextUseCase {
  async execute(
    user: { role: string; barbershopId?: string },
    barbershopIdParam?: string
  ): Promise<CancellationContextResult> {
    const barbershopId = user.role === "MASTER_ADMIN" ? barbershopIdParam : user.barbershopId;

    if (!barbershopId) {
      return emptyContext();
    }

    const [barbershop, subscription] = await Promise.all([
      cancellationContextRepository.findBarbershop(barbershopId),
      cancellationContextRepository.findSubscription(barbershopId),
    ]);

    if (!barbershop) {
      throw new AppError("Salão não encontrado", 404);
    }

    const [
      appointmentsTotal,
      appointmentsCompleted,
      queueCompleted,
      postsPublished,
      completedQueueItems,
      services,
    ] = await Promise.all([
      cancellationContextRepository.countAppointmentsTotal(barbershopId),
      cancellationContextRepository.countAppointmentsCompleted(barbershopId),
      cancellationContextRepository.countQueueItem(barbershopId),
      cancellationContextRepository.countFeedPost(barbershopId),
      cancellationContextRepository.listQueueItem(barbershopId),
      cancellationContextRepository.listService(barbershopId),
    ]);

    const serviceMap = new Map<string, number>(
      services.map((s: { id: string; price: number }) => [s.id, s.price])
    );

    const revenue = completedQueueItems.reduce(
      (sum: number, q: { finalPrice: number | null; serviceId: string }) => {
        return sum + (q.finalPrice ?? serviceMap.get(q.serviceId) ?? 0);
      },
      0
    );

    const uniqueCustomers = new Set(
      completedQueueItems
        .map((q: { whatsapp: string }) => (q.whatsapp || "").trim())
        .filter(Boolean)
    ).size;

    const startRef = subscription?.startDate ?? barbershop.createdAt;
    const usageDays = Math.max(
      0,
      Math.floor((Date.now() - startRef.getTime()) / (1000 * 60 * 60 * 24))
    );

    let savingsSoFar = 0;
    let yearlySavingsPerYear = 0;
    let currentBillingCycle: "MONTHLY" | "YEARLY" | null = null;

    if (subscription) {
      const plans = await cancellationContextRepository.listPlan();

      const economics = computePlanEconomics({
        plans,
        currentPlanId: subscription.planId,
        subscriptionStart: subscription.startDate,
      });

      savingsSoFar = economics.savedSoFar;
      yearlySavingsPerYear = economics.yearlySavingsPerYear;
      currentBillingCycle = economics.currentBillingCycle;
    }

    const hasUsage =
      appointmentsCompleted > 0 || queueCompleted > 0 || postsPublished > 0 || revenue > 0;

    let proratedRefundAvailable = false;
    let refundProvider: "ABACATEPAY" | "MERCADOPAGO" | "ASAAS" | null = null;

    if (subscription) {
      const info = await getProratedRefundInfo({
        barbershopId,
        subscription: {
          id: subscription.id,
          startDate: subscription.startDate,
          endDate: subscription.endDate,
          plan: subscription.plan,
        },
      });
      proratedRefundAvailable = info.available;
      refundProvider = info.provider;
    }

    return {
      hasUsage,
      usageDays,
      appointmentsTotal,
      appointmentsCompleted,
      queueCompleted,
      postsPublished,
      revenue: Math.round(revenue * 100) / 100,
      uniqueCustomers,
      savingsSoFar,
      yearlySavingsPerYear,
      currentBillingCycle,
      planName: subscription?.plan?.name ?? null,
      proratedRefundAvailable,
      refundProvider,
    };
  }
}
