import { getSubscriptionControllerRepository } from "@/modules/subscriptions/infra/persistence/getSubscriptionControllerRepository";
import { FastifyRequest, FastifyReply } from "fastify";

import { AppError } from "@/shared/errors/AppError";
import { buildSubscriptionResponse } from "../../utils/subscriptionMapper";
import { computePlanEconomics } from "../../utils/planEconomics";
import { TRIAL_DAYS } from "@/shared/constants/subscription";

async function loadActivePlans() {
  return getSubscriptionControllerRepository.listPlan();
}

export class GetSubscriptionController {
  async handle(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const user = request.user!;

    let barbershopId: string;

    if (user.role === "MASTER_ADMIN") {
      const { id } = request.params as { id?: string };
      const q = request.query as { barbershopId?: string };
      barbershopId = id ?? q.barbershopId ?? "";
      if (!barbershopId) throw new AppError("Informe o barbershopId", 400);
    } else {
      if (!user.barbershopId) throw new AppError("Usuário sem salão vinculado", 400);
      barbershopId = user.barbershopId;
    }

    const barbershop = await getSubscriptionControllerRepository.findBarbershop(barbershopId);

    if (!barbershop) throw new AppError("Salão não encontrado", 404);

    const subscription = await getSubscriptionControllerRepository.findSubscription(barbershopId);

    const plans = await loadActivePlans();
    const adminPlanGrant =
      barbershop.adminPlanGrant && !barbershop.adminPlanGrant.revokedAt
        ? {
            planId: barbershop.adminPlanGrant.planId,
            planName: barbershop.adminPlanGrant.plan.name,
            planPrice: barbershop.adminPlanGrant.plan.price,
            planBillingCycle: barbershop.adminPlanGrant.plan.billingCycle,
            planHasDashboard: barbershop.adminPlanGrant.plan.hasDashboard,
            planTierKey: barbershop.adminPlanGrant.plan.tierKey,
            grantedAt: barbershop.adminPlanGrant.grantedAt,
          }
        : null;

    // Trial: quando existe assinatura TRIALING, o fim real é o endDate
    // (trialDays customizado no assistente / extend-trial). Sem assinatura,
    // ou em outro status, cai no padrão createdAt + TRIAL_DAYS.
    let trialEndsAt = new Date(barbershop.createdAt);
    trialEndsAt.setDate(trialEndsAt.getDate() + TRIAL_DAYS);
    if (subscription?.status === "TRIALING" && subscription.endDate) {
      trialEndsAt = new Date(subscription.endDate);
    }
    const now = new Date();
    const isInTrial = now <= trialEndsAt;
    const daysRemainingInTrial = isInTrial
      ? Math.max(0, Math.ceil((trialEndsAt.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)))
      : 0;
    const trial = {
      isInTrial,
      trialEndsAt,
      daysRemainingInTrial,
      isExpired: !isInTrial,
    };

    if (!subscription) {
      const economics = computePlanEconomics({ plans });

      return reply.send({
        success: true,
        data: {
          subscription: null,
          adminPlanGrant,
          trial,
          economics,
          plans,
        },
      });
    }

    const dto = buildSubscriptionResponse(subscription, barbershop.createdAt, TRIAL_DAYS);
    const economics = computePlanEconomics({
      plans,
      currentPlanId: subscription.planId,
      subscriptionStart: subscription.startDate,
    });

    return reply.send({
      success: true,
      data: {
        subscription: dto,
        adminPlanGrant,
        trial,
        invoices: subscription.invoices,
        economics,
        plans,
      },
    });
  }
}
