import { FastifyRequest, FastifyReply } from "fastify";
import { prisma } from "@/libs/prismaClient";
import { AppError } from "@/shared/errors/AppError";
import { TRIAL_DAYS } from "@/shared/constants/subscription";

/**
 * Bloqueia rotas de dashboard (financeiro / relatórios do salão)
 * quando o plano ativo tem hasDashboard = false.
 *
 * Regra de produto: os primeiros TRIAL_DAYS (desde barbershop.createdAt)
 * são sempre Pro completo — mesmo se o dono já escolheu/assinou Essencial.
 * Após o trial, aplica o plano efetivo (downgrade automático para Essencial).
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

  const barbershop = await prisma.barbershop.findUnique({
    where: { id: user.barbershopId },
    select: {
      createdAt: true,
      adminPlanGrant: {
        select: {
          revokedAt: true,
          plan: { select: { hasDashboard: true, name: true } },
        },
      },
      subscriptions: {
        select: {
          status: true,
          plan: { select: { hasDashboard: true, name: true } },
        },
        orderBy: { createdAt: "desc" },
        take: 1,
      },
    },
  });

  if (!barbershop) throw new AppError("Salão não encontrado", 404);

  const trialEnd = new Date(barbershop.createdAt);
  trialEnd.setDate(trialEnd.getDate() + TRIAL_DAYS);
  const grant = barbershop.adminPlanGrant;
  const sub = barbershop.subscriptions[0];
  const activeGrant = grant && !grant.revokedAt ? grant : null;
  if (!activeGrant && new Date() <= trialEnd) return;

  const effectivePlan = activeGrant?.plan ?? sub?.plan;
  const effectiveStatus = activeGrant ? "ACTIVE" : sub?.status;
  if (!effectivePlan || !effectiveStatus || !["ACTIVE", "TRIALING"].includes(effectiveStatus)) {
    return;
  }

  if (effectivePlan.hasDashboard === false) {
    throw new AppError(
      JSON.stringify({
        code: "DASHBOARD_REQUIRED",
        message:
          "Seu plano não inclui dashboard de relatórios e financeiro. Faça upgrade para o Pro.",
        upgradeHint: "pro",
      }),
      403
    );
  }
}
