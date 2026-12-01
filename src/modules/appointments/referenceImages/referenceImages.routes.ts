import type { FastifyInstance } from "fastify";
import { authenticate } from "@/shared/infra/http/middlewares/authenticate";
import { authorize } from "@/shared/infra/http/middlewares/authorize";
import { checkSubscription } from "@/shared/infra/http/middlewares/checkSubscription";
import { setRlsContext } from "@/shared/infra/http/middlewares/setRlsContext";
import { ReferenceImageController } from "./ReferenceImageController";
import {
  PUBLIC_UPLOAD_RATE_LIMIT_MAX,
  STAFF_UPLOAD_RATE_LIMIT_MAX,
} from "./constants";

/**
 * Rotas das IMAGENS DE REFERÊNCIA.
 *
 * Público (cliente na agenda):
 *  · `POST   /barbershops/:barbershopId/reference-images/upload`
 *  · `DELETE /barbershops/:barbershopId/reference-images/:id`
 *  · `PATCH  /barbershops/:barbershopId/reference-images/:id`
 *  · `GET    /barbershops/:barbershopId/reference-images/config`
 *
 * Painel:
 *  · `PATCH  /barbershops/:barbershopId/reference-images/settings` (dono)
 *  · `POST   /appointments/reference-images/upload`                 (staff)
 *  · `GET    /appointments/:id/reference-images`                    (staff)
 *  · `DELETE /appointments/:id/reference-images/:imageId`           (dono)
 */
export async function referenceImagesRoutes(app: FastifyInstance) {
  const controller = new ReferenceImageController();

  const staffGuard = [
    authenticate,
    authorize(["MASTER_ADMIN", "OWNER", "EMPLOYEE"]),
    checkSubscription,
    setRlsContext,
  ];

  const ownerGuard = [
    authenticate,
    authorize(["MASTER_ADMIN", "OWNER"]),
    checkSubscription,
    setRlsContext,
  ];

  // ─── Público ─────────────────────────────────────────────────────────────

  /**
   * Upload do cliente.
   *
   * Rate-limit dedicado por IP (10/min): upload é caro (decode + storage) e
   * não pode virar vetor de exaustão. O limite por salão e por telefone vive
   * no use case (PENDINGS acumulados).
   */
  app.post(
    "/barbershops/:barbershopId/reference-images/upload",
    {
      config: {
        rateLimit: {
          max: PUBLIC_UPLOAD_RATE_LIMIT_MAX,
          timeWindow: "1 minute",
        },
      },
    },
    controller.uploadPublic.bind(controller)
  );

  // Apaga uma imagem que ainda não foi anexada (cliente desistiu).
  app.delete(
    "/barbershops/:barbershopId/reference-images/:id",
    controller.deletePending.bind(controller)
  );

  // Atualiza a legenda de uma imagem que ainda não foi anexada.
  app.patch(
    "/barbershops/:barbershopId/reference-images/:id",
    controller.updatePendingCaption.bind(controller)
  );

  // Configuração pública (o front decide se renderiza o bloco).
  app.get(
    "/barbershops/:barbershopId/reference-images/config",
    controller.getConfig.bind(controller)
  );

  // ─── Painel ──────────────────────────────────────────────────────────────

  // Chave do dono ("Receber imagens de referência").
  app.patch(
    "/barbershops/:barbershopId/reference-images/settings",
    { preHandler: ownerGuard },
    controller.updateSettings.bind(controller)
  );

  // Upload pelo painel (dono/staff).
  app.post(
    "/appointments/reference-images/upload",
    {
      preHandler: staffGuard,
      config: {
        rateLimit: {
          max: STAFF_UPLOAD_RATE_LIMIT_MAX,
          timeWindow: "1 minute",
        },
      },
    },
    controller.uploadStaff.bind(controller)
  );

  // Galeria do agendamento (URLs assinadas de curta duração).
  app.get(
    "/appointments/:id/reference-images",
    { preHandler: staffGuard },
    controller.list.bind(controller)
  );

  // Remoção pelo dono (LGPD).
  app.delete(
    "/appointments/:id/reference-images/:imageId",
    { preHandler: ownerGuard },
    controller.delete.bind(controller)
  );
}
