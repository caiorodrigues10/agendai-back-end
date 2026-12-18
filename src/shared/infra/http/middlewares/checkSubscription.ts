import { FastifyRequest, FastifyReply } from "fastify";
import { prisma } from "@/libs/prismaClient";
import { AppError } from "@/shared/errors/AppError";
import { SUBSCRIPTION_MESSAGES } from "@/shared/constants/subscriptionMessages";
import { blockOwnerCpfs } from "@/modules/subscriptions/utils/checkBarbershopAccess";
import { assertCpfNotBlocked } from "@/shared/services/blockedEntityService";
import { evaluateSubscriptionAccess, accessError } from "@/shared/services/accessPolicy";
import { getCachedAccess, setCachedAccess } from "./subscriptionAccessCache";
import { getAvailablePlans } from "@/shared/utils/planUtils";

export { invalidateSubscriptionCache } from "./subscriptionAccessCache";

/**
 * Middleware que verifica se a barbearia do usuário autenticado
 * possui acesso ativo (trial de 30 dias sem cartão, ou assinatura paga).
 *
 * Adaptador: a regra mora em `shared/services/accessPolicy`
 * (`evaluateSubscriptionAccess`), a mesma que o assistente de WhatsApp
 * aplica — aqui só a traduzimos para `AppError` no padrão da API.
 */
export async function checkSubscription(
  request: FastifyRequest,
  _reply: FastifyReply
): Promise<void> {
  const user = request.user;

  if (!user || user.role === "MASTER_ADMIN") return;

  const dbUser = await prisma.user.findUnique({
    where: { id: user.id },
    select: { cpf: true },
  });
  if (dbUser?.cpf) {
    await assertCpfNotBlocked(dbUser.cpf);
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
        message: SUBSCRIPTION_MESSAGES.NO_SUBSCRIPTION,
        plans,
        barbershopId: user.barbershopId,
      }),
      402
    );
  }

  const decision = await evaluateSubscriptionAccess(user.barbershopId);
  if (decision.allowed) {
    await setCachedAccess(user.barbershopId, true);
    return;
  }

  await setCachedAccess(user.barbershopId, false);

  if (decision.code !== "SUBSCRIPTION_REQUIRED") {
    // Salão inativo/não encontrado: mesmo 403 simples de sempre.
    throw accessError(decision);
  }

  if (decision.details?.shouldBlockOwnerCpfs) {
    blockOwnerCpfs(user.barbershopId).catch((err) =>
      request.log.warn({ err }, "checkSubscription: falha ao bloquear CPFs dos owners")
    );
  }

  const plans = await getAvailablePlans();

  throw new AppError(
    JSON.stringify({
      code: "SUBSCRIPTION_REQUIRED",
      message: decision.message,
      plans,
      barbershopId: user.barbershopId,
      ...(decision.details?.subscriptionStatus
        ? { subscriptionStatus: decision.details.subscriptionStatus }
        : {}),
    }),
    402
  );
}
