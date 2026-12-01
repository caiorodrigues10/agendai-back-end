import type { FastifyInstance } from "fastify";
import { authenticate } from "@/shared/infra/http/middlewares/authenticate";
import { authorize } from "@/shared/infra/http/middlewares/authorize";
import { checkSubscription } from "@/shared/infra/http/middlewares/checkSubscription";
import { checkDashboardAccess } from "@/shared/infra/http/middlewares/checkDashboardAccess";
import { setRlsContext } from "@/shared/infra/http/middlewares/setRlsContext";
import { PromotionController } from "./promotionController";

/**
 * Rotas de Promoções (cupons e promoções automáticas) — apenas o dono.
 *
 * O storage é a tabela `vouchers` (modelo `Voucher` do legado, estendido).
 * As rotas legadas `/vouchers` continuam ativas para compatibilidade.
 */
export async function promotionRoutes(app: FastifyInstance) {
  const controller = new PromotionController();

  const ownerGuard = [
    authenticate,
    authorize(["MASTER_ADMIN", "OWNER"]),
    checkSubscription,
    checkDashboardAccess,
    setRlsContext,
  ];

  app.get(
    "/barbershops/:barbershopId/promotions",
    { preHandler: ownerGuard },
    controller.list.bind(controller)
  );

  app.post(
    "/barbershops/:barbershopId/promotions",
    { preHandler: ownerGuard },
    controller.create.bind(controller)
  );

  app.get(
    "/barbershops/:barbershopId/promotions/:id",
    { preHandler: ownerGuard },
    controller.get.bind(controller)
  );

  app.patch(
    "/barbershops/:barbershopId/promotions/:id",
    { preHandler: ownerGuard },
    controller.update.bind(controller)
  );

  app.post(
    "/barbershops/:barbershopId/promotions/:id/activate",
    { preHandler: ownerGuard },
    controller.activate.bind(controller)
  );

  app.post(
    "/barbershops/:barbershopId/promotions/:id/pause",
    { preHandler: ownerGuard },
    controller.pause.bind(controller)
  );

  app.post(
    "/barbershops/:barbershopId/promotions/:id/duplicate",
    { preHandler: ownerGuard },
    controller.duplicate.bind(controller)
  );

  app.delete(
    "/barbershops/:barbershopId/promotions/:id",
    { preHandler: ownerGuard },
    controller.remove.bind(controller)
  );

  app.get(
    "/barbershops/:barbershopId/promotions/:id/usages",
    { preHandler: ownerGuard },
    controller.listUsages.bind(controller)
  );
}
