import type { FastifyInstance } from "fastify";
import { authenticate } from "@/shared/infra/http/middlewares/authenticate";
import { authorize } from "@/shared/infra/http/middlewares/authorize";
import { checkSubscription } from "@/shared/infra/http/middlewares/checkSubscription";
import { checkDashboardAccess } from "@/shared/infra/http/middlewares/checkDashboardAccess";
import { setRlsContext } from "@/shared/infra/http/middlewares/setRlsContext";
import { OfferController } from "./offerController";
import { OfferUseCases } from "./offerUseCases";
import { pricingPreviewSchema } from "@/modules/pricingEngine/pricingSchema";

/**
 * Rotas de ofertas (combos e promoções) e de preço.
 *
 * · público  → `GET /barbershops/:id/offers`, `POST /barbershops/:id/offers/quote`,
 *              `POST /barbershops/:id/offers/coupon` (rate limit próprio);
 * · dono     → `POST /barbershops/:id/pricing/preview` (mesmo motor, canal OWNER).
 */
export async function offerRoutes(app: FastifyInstance) {
  const controller = new OfferController();
  const useCases = new OfferUseCases();

  // Rate-limit das rotas públicas (mesmo padrão da agenda pública: 5/min/IP).
  const publicRateLimit = {
    config: {
      rateLimit: {
        max: 10,
        timeWindow: "1 minute",
      },
    },
  };

  app.get(
    "/barbershops/:barbershopId/offers",
    publicRateLimit,
    controller.list.bind(controller)
  );

  app.post(
    "/barbershops/:barbershopId/offers/quote",
    publicRateLimit,
    controller.quote.bind(controller)
  );

  app.post(
    "/barbershops/:barbershopId/offers/coupon",
    publicRateLimit,
    controller.validateCoupon.bind(controller)
  );

  const ownerGuard = [
    authenticate,
    authorize(["MASTER_ADMIN", "OWNER"]),
    checkSubscription,
    checkDashboardAccess,
    setRlsContext,
  ];

  app.post(
    "/barbershops/:barbershopId/pricing/preview",
    { preHandler: ownerGuard },
    async (request, reply) => {
      const { barbershopId } = request.params as { barbershopId: string };
      const user = request.user!;
      const body = pricingPreviewSchema.parse(request.body);
      const quote = await useCases.quote(barbershopId, body, {
        channel: "OWNER",
        clientId: null,
        staffId: body.staffId ?? null,
      });
      void user;
      reply.send({ success: true, data: quote });
    }
  );
}
