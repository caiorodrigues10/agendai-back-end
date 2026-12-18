import { FastifyRequest, FastifyReply } from "fastify";
import { AppError } from "@/shared/errors/AppError";
import { evaluateDashboardAccess, accessError } from "@/shared/services/accessPolicy";

/**
 * Bloqueia rotas de dashboard (financeiro / relatórios do salão)
 * quando o plano ativo tem hasDashboard = false.
 *
 * Regra de produto: os primeiros TRIAL_DAYS (desde barbershop.createdAt)
 * são sempre Pro completo — mesmo se o dono já escolheu/assinou Essencial.
 * Após o trial, aplica o plano efetivo (downgrade automático para Essencial).
 *
 * Adaptador: a regra mora em `shared/services/accessPolicy`
 * (`evaluateDashboardAccess`), a mesma que o assistente de WhatsApp aplica.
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

  const decision = await evaluateDashboardAccess(user.barbershopId);
  if (decision.allowed) return;
  throw accessError(decision);
}
