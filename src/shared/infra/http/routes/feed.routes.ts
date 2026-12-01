import { FastifyInstance } from "fastify";
import { authenticate } from "../middlewares/authenticate";
import { authenticateOptional } from "../middlewares/authenticateOptional";
import { authorize } from "../middlewares/authorize";
import { checkSubscription } from "../middlewares/checkSubscription";
import { setRlsContext } from "../middlewares/setRlsContext";
import { FeedController } from "@/modules/feed/controllers/FeedController";
import { UploadVideoController } from "@/modules/feed/useCases/uploadVideo";
import { socialRoutes } from "@/modules/feed/social/social.routes";
import {
  postsDisabledGuard,
  publicPostsEmptyGuard,
} from "../middlewares/postsFeatureFlag";

export async function feedRoutes(app: FastifyInstance) {
  await socialRoutes(app);
  const feed = new FeedController();
  const uploadVideoController = new UploadVideoController();

  const staffGuard = [
    authenticate,
    authorize(["MASTER_ADMIN", "OWNER", "EMPLOYEE"]),
    checkSubscription,
    setRlsContext,
  ];

  // Leitura pública — o perfil da barbearia exibe o feed para visitantes.
  // Com `POSTS_ENABLED=false` (default) responde 200 com lista VAZIA: nenhum
  // post antigo é exposto e o cliente antigo não quebra (o contrato público
  // é "lista de posts"; 404 quebraria a página do salão).
  app.get("/feed", { onRequest: publicPostsEmptyGuard }, feed.list.bind(feed));

  // Criação/remoção — staff da barbearia. Módulo desligado → 404 (sem tocar
  // banco, storage ou fila de broadcast).
  app.post(
    "/feed",
    { onRequest: postsDisabledGuard, preHandler: staffGuard },
    feed.create.bind(feed)
  );
  app.delete(
    "/feed/:id",
    { onRequest: postsDisabledGuard, preHandler: staffGuard },
    feed.delete.bind(feed)
  );

  // PATCH: curtir é público (só campo likes); edição de conteúdo exige staff.
  // O controller decide com base nos campos enviados e em request.user.
  app.patch(
    "/feed/:id",
    { onRequest: postsDisabledGuard, preHandler: [authenticateOptional] },
    feed.update.bind(feed)
  );

  // Upload de vídeo para posts
  app.post(
    "/feed/:barbershopId/video",
    { onRequest: postsDisabledGuard, preHandler: staffGuard },
    (req, rep) => uploadVideoController.upload(req, rep)
  );
}
