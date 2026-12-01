import { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { authenticateOptional } from "@/shared/infra/http/middlewares/authenticateOptional";
import { authenticateClient } from "@/shared/infra/http/middlewares/authenticateClient";
import {
  postsDisabledGuard,
  publicPostsEmptyGuard,
} from "@/shared/infra/http/middlewares/postsFeatureFlag";
import { SocialController } from "./socialController";

// The client portal uses opaque OTP sessions; salon staff use the existing JWT.
async function authenticateSocialActor(req: FastifyRequest, reply: FastifyReply) {
  await authenticateOptional(req, reply);
  if (!req.user) await authenticateClient(req, reply);
}

/**
 * Perfil social público do salão.
 *
 * Com `POSTS_ENABLED=false` (default) o módulo de Posts não existe para fora:
 *  - LISTAS (stories, gallery, tagged) → 200 com lista VAZIA (o contrato
 *    público é "lista"; 404 quebraria a página do salão e clientes antigos);
 *  - POSTS/Comentários (rota por id) → 404 (o post não existe para fora).
 *
 * Nenhum post antigo é exposto e nenhuma consulta ao banco é feita.
 */
export async function socialRoutes(app: FastifyInstance) {
  const controller = new SocialController();
  const base = "/salons/:salonId";
  app.get(
    `${base}/posts/:postId`,
    { onRequest: postsDisabledGuard },
    controller.post.bind(controller)
  );
  app.get(
    `${base}/stories`,
    { onRequest: publicPostsEmptyGuard },
    controller.stories.bind(controller)
  );
  app.get(
    `${base}/gallery`,
    { onRequest: publicPostsEmptyGuard },
    controller.gallery.bind(controller)
  );
  app.get(
    `${base}/posts/:postId/comments`,
    { onRequest: postsDisabledGuard },
    controller.comments.bind(controller)
  );
  app.post(`${base}/posts/:postId/comments`, {
    onRequest: postsDisabledGuard,
    preHandler: [authenticateSocialActor], config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
  }, controller.comment.bind(controller));
  app.delete(`${base}/posts/:postId/comments/:commentId`, { onRequest: postsDisabledGuard, preHandler: [authenticateSocialActor] }, controller.deleteComment.bind(controller));
  app.get(`${base}/tagged`, { onRequest: publicPostsEmptyGuard, preHandler: [authenticateOptional] }, controller.tagged.bind(controller));
  app.post(`${base}/posts/:postId/tags`, {
    onRequest: postsDisabledGuard,
    preHandler: [authenticateSocialActor], config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
  }, controller.requestTag.bind(controller));
  app.patch(`${base}/tags/:tagId`, { onRequest: postsDisabledGuard, preHandler: [authenticateSocialActor] }, controller.moderateTag.bind(controller));
}
