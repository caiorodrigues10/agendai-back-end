import { FastifyInstance } from "fastify";
import { authenticate } from "@/shared/infra/http/middlewares/authenticate";
import { authorize } from "@/shared/infra/http/middlewares/authorize";
import { checkSubscription } from "@/shared/infra/http/middlewares/checkSubscription";
import { setRlsContext } from "@/shared/infra/http/middlewares/setRlsContext";
import { requirePermission } from "@/shared/infra/http/middlewares/requirePermission";
import { getRevenueByArea } from "./areaRevenue";
import { ProfitController } from "./profitController";

export async function profitRoutes(app: FastifyInstance) {
  const controller = new ProfitController();

  const ownerRoles = ["MASTER_ADMIN", "OWNER"];
  const ownerGuard = [authenticate, authorize(ownerRoles), checkSubscription, setRlsContext];
  // Leitura de lucro/relatórios: EMPLOYEE com REPORTS_VIEW (OWNER/MASTER_ADMIN passam).
  const viewGuard = [authenticate, checkSubscription, setRlsContext, requirePermission("REPORTS_VIEW")];

  app.get(
    "/barbershops/:barbershopId/profit/settings",
    { preHandler: viewGuard },
    controller.getSettings.bind(controller)
  );

  app.put(
    "/barbershops/:barbershopId/profit/settings",
    { preHandler: ownerGuard },
    controller.updateSettings.bind(controller)
  );

  app.get(
    "/barbershops/:barbershopId/profit/period/:period",
    { preHandler: viewGuard },
    controller.getPeriodProfit.bind(controller)
  );

  app.post(
    "/barbershops/:barbershopId/profit/compute",
    { preHandler: ownerGuard },
    controller.computePeriod.bind(controller)
  );

  app.get(
    "/barbershops/:barbershopId/profit/trend",
    { preHandler: viewGuard },
    controller.getTrend.bind(controller)
  );

  app.get(
    "/barbershops/:barbershopId/profit/by-area/:period",
    { preHandler: viewGuard },
    getRevenueByArea
  );

  app.get(
    "/barbershops/:barbershopId/profit/by-service",
    { preHandler: viewGuard },
    controller.getByService.bind(controller)
  );

  app.get(
    "/barbershops/:barbershopId/profit/by-staff",
    { preHandler: viewGuard },
    controller.getByStaff.bind(controller)
  );
}
