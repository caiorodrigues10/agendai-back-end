import { FastifyRequest, FastifyReply } from "fastify";
import { AppError } from "@/shared/errors/AppError";
import { blockOwnerCpfs } from "@/modules/subscriptions/utils/checkBarbershopAccess";
import { getCachedAccess, setCachedAccess } from "./subscriptionAccessCache";
import { getAvailablePlans } from "@/shared/utils/planUtils";
import {
  evaluateActorCpfAccess,
  evaluateSubscriptionAccess,
  getBarbershopAccessSnapshot,
  shouldBlockOwnerCpfsForDecision,
} from "@/shared/services/barbershopAccessPolicy";

export { invalidateSubscriptionCache } from "./subscriptionAccessCache";

/**
 * Adaptador HTTP da política compartilhada de assinatura.
 *
 * A regra de acesso não mora mais no middleware: ele só traduz a decisão
 * para o formato HTTP já usado pelo front.
 */
export async function checkSubscription(
  request: FastifyRequest,
  _reply: FastifyReply
): Promise<void> {
  const user = request.user;

  if (!user || user.role === "MASTER_ADMIN") return;

  const cpf = await evaluateActorCpfAccess(user.id, user.role);
  if (!cpf.allowed) {
    const reason = typeof cpf.details?.reason === "string" ? cpf.details.reason : undefined;
    const blockedAt =
      cpf.details?.blockedAt instanceof Date ? cpf.details.blockedAt.toISOString() : undefined;

    throw new AppError(
      JSON.stringify({
        code: cpf.code,
        message: cpf.message,
        ...(reason !== undefined ? { reason } : {}),
        ...(blockedAt !== undefined ? { blockedAt } : {}),
      }),
      cpf.statusCode
    );
  }

  if (!user.barbershopId) {
    throw new AppError("Usuário não vinculado a nenhum salão", 400);
  }

  const cached = await getCachedAccess(user.barbershopId);
  if (cached === true) return;
  if (cached === false) {
    const plans = await getAvailablePlans();
    throw new AppError(
      JSON.stringify({
        code: "SUBSCRIPTION_REQUIRED",
        message: "Assinatura inativa. Assine um plano para continuar usando a plataforma.",
        plans,
        barbershopId: user.barbershopId,
      }),
      402
    );
  }

  const snapshot = await getBarbershopAccessSnapshot(user.barbershopId);
  if (!snapshot) {
    await setCachedAccess(user.barbershopId, false);
    throw new AppError("Salão inativo ou não encontrado", 403);
  }

  const access = evaluateSubscriptionAccess(snapshot, new Date());
  if (access.allowed) {
    await setCachedAccess(user.barbershopId, true);
    return;
  }

  await setCachedAccess(user.barbershopId, false);

  const plans = await getAvailablePlans();
  const subscriptionStatus = snapshot.subscriptions[0]?.status;
  if (shouldBlockOwnerCpfsForDecision(access, subscriptionStatus)) {
    blockOwnerCpfs(user.barbershopId).catch((err) =>
      request.log.warn({ err }, "checkSubscription: falha ao bloquear CPFs dos owners")
    );
  }

  throw new AppError(
    JSON.stringify({
      code: access.code,
      message: access.message,
      plans,
      barbershopId: user.barbershopId,
      ...(subscriptionStatus ? { subscriptionStatus } : {}),
    }),
    access.statusCode
  );
}
