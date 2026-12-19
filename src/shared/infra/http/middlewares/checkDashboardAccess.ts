import { FastifyRequest, FastifyReply } from "fastify";
import { AppError } from "@/shared/errors/AppError";
import {
  evaluateDashboardAccess,
  getBarbershopAccessSnapshot,
} from "@/shared/services/barbershopAccessPolicy";

/**
 * Adaptador HTTP da política compartilhada de dashboard.
 *
 * O plano efetivo (grant, trial ou assinatura) é avaliado no serviço; este
 * middleware só converte uma recusa no formato esperado pelo front.
 */
export async function checkDashboardAccess(
  request: FastifyRequest,
  _reply: FastifyReply
): Promise<void> {
  const user = request.user;
  if (!user || user.role === "MASTER_ADMIN") return;

  if (!user.barbershopId) {
    throw new AppError("Usuário não vinculado a nenhum salão", 400);
  }

  const snapshot = await getBarbershopAccessSnapshot(user.barbershopId);
  if (!snapshot) throw new AppError("Salão não encontrado", 404);

  const access = evaluateDashboardAccess(snapshot, new Date());
  if (access.allowed) return;

  throw new AppError(
    JSON.stringify({
      code: access.code,
      message: access.message,
      ...(access.details ?? {}),
    }),
    access.statusCode
  );
}
