import { FastifyRequest, FastifyReply } from "fastify";
import { AppError } from "@/shared/errors/AppError";
import {
  evaluateProductsInventoryAccess,
  getBarbershopAccessSnapshot,
} from "@/shared/services/barbershopAccessPolicy";

/** Adaptador HTTP da política compartilhada de produtos/estoque. */
export async function checkProductsInventoryAccess(
  request: FastifyRequest,
  _reply: FastifyReply
): Promise<void> {
  const user = request.user;
  if (!user) throw new AppError("Não autenticado", 401);
  if (user.role === "MASTER_ADMIN") return;
  if (!user.barbershopId) throw new AppError("Usuário não vinculado a nenhum salão", 400);

  const snapshot = await getBarbershopAccessSnapshot(user.barbershopId);
  if (!snapshot) throw new AppError("Salão não encontrado", 404);

  const access = evaluateProductsInventoryAccess(snapshot, new Date());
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
