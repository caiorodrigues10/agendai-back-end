import { subscriptionEconomicsControllerRepository } from "@/modules/subscriptions/infra/persistence/subscriptionEconomicsControllerRepository";
import { FastifyRequest, FastifyReply } from "fastify";

import { computePlatformEconomics } from "../../utils/planEconomics";

export class SubscriptionEconomicsController {
  async handle(_request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const [plans, subscriptions] = await Promise.all([
      subscriptionEconomicsControllerRepository.listPlan(),
      subscriptionEconomicsControllerRepository.listSubscription(),
    ]);

    const economics = computePlatformEconomics({ plans, subscriptions });

    return reply.send({
      success: true,
      data: {
        ...economics,
        plans,
      },
    });
  }
}
