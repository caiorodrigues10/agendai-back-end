import { FastifyRequest, FastifyReply } from "fastify";
import { AppError } from "@/shared/errors/AppError";
import { evaluateProductsInventoryAccess, accessError } from "@/shared/services/accessPolicy";

/**
 * Adaptador: a regra de capacidade de produtos/estoque mora em
 * `shared/services/accessPolicy` (`evaluateProductsInventoryAccess`).
 */
export async function checkProductsInventoryAccess(
  request: FastifyRequest,
  _reply: FastifyReply
): Promise<void> {
  const user = request.user;
  if (!user) throw new AppError("Não autenticado", 401);
  if (user.role === "MASTER_ADMIN") return;
  if (!user.barbershopId) throw new AppError("Usuário não vinculado a nenhum salão", 400);

  const decision = await evaluateProductsInventoryAccess(user.barbershopId, user.role);
  if (decision.allowed) return;
  throw accessError(decision);
}
