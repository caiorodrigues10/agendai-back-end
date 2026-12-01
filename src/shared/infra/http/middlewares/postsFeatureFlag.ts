import type { FastifyReply, FastifyRequest } from "fastify";
import { isPostsEnabled } from "@/config/env";
import { AppError } from "@/shared/errors/AppError";

/**
 * Guard da feature flag do módulo de Posts (Design v3).
 *
 * Com `POSTS_ENABLED=false` (default) o módulo **não existe para fora**:
 * as rotas continuam REGISTRADAS (o OpenAPI/golden do contrato não muda),
 * mas respondem 404 no `onRequest` — antes de qualquer acesso ao banco, ao
 * renderizador, ao Cloudinary ou ao pool de worker.
 *
 * A rota "não registrada" e a "registrada que responde 404" têm o mesmo
 * efeito para o cliente; manter o registro evita que o documento do contrato
 * oscile conforme a flag.
 */
export async function postsDisabledGuard(
  _request: FastifyRequest,
  _reply: FastifyReply
): Promise<void> {
  if (isPostsEnabled()) return;
  throw new AppError(
    "Recurso não encontrado.",
    404,
    undefined,
    "POSTS_DISABLED"
  );
}

/**
 * Guard das leituras PÚBLICAS de posts (feed, stories, galeria, marcações).
 *
 * Com o módulo desligado, a leitura responde **200 com lista vazia** — não
 * 404. Motivo: o contrato público é "lista de posts"; um 404 quebraria
 * clientes antigos (que já esperam 200) e a página pública do salão cairia
 * em erro em vez de simplesmente não mostrar publicações.
 *
 * Nenhum post antigo é exposto: a lista volta vazia, sem tocar o banco.
 */
export async function publicPostsEmptyGuard(
  _request: FastifyRequest,
  reply: FastifyReply
): Promise<void> {
  if (isPostsEnabled()) return;
  reply.status(200).send({ success: true, data: [] });
}
