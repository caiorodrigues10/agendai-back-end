import { runTransaction, type AppTx } from "@/shared/infra/persistence/transactions";
import { adminAccountActionsControllerRepository } from "@/modules/admin/infra/persistence/adminAccountActionsControllerRepository";
import { FastifyRequest, FastifyReply } from "fastify";
import { sign, Secret } from "jsonwebtoken";

import auth from "@/config/auth";
import { AppError } from "@/shared/errors/AppError";
import { TRIAL_DAYS } from "@/shared/constants/subscription";
import { effectiveTrialEnd } from "@/shared/utils/subscriptionAccess";
import { invalidateSubscriptionCache } from "@/shared/infra/http/middlewares/subscriptionAccessCache";
import {
  adminAccountIdParamsSchema,
  adminAccountReasonSchema,
  adminAccountExtendTrialSchema,
  adminAccountChangePlanSchema,
} from "../schemas/adminAccountsSchemas";

const IMPERSONATION_TTL_SECONDS = 30 * 60;
const DAY_MS = 86_400_000;

type ImpressionSnap = {
  active?: boolean;
  approvalStatus?: string;
  endDate?: string | null;
  planId?: string;
  planGrant?: { planId: string; active: boolean } | null;
};

/**
 * Ações de controle do master sobre uma conta (salão).
 * Toda ação exige motivo ≥10 caracteres, grava AuditLog com antes/depois + IP
 * e, quando crítica, cria AdminNotification (ACCOUNT_ACTION).
 */
export class AdminAccountActionsController {
  private async loadShop(id: string) {
    const shop = await adminAccountActionsControllerRepository.findBarbershopForLoadShop(id);
    if (!shop) throw new AppError("Conta não encontrada", 404);
    return shop;
  }

  private async audit(
    request: FastifyRequest,
    action: string,
    shopId: string,
    reason: string,
    before: ImpressionSnap | null,
    after: ImpressionSnap | null,
    client?: Pick<AppTx, "auditLog">
  ) {
    if (!request.user) return;
    await adminAccountActionsControllerRepository.recordAuditLog(client, {
      data: {
        userId: request.user.id,
        action,
        resource: "Barbershop",
        resourceId: shopId,
        details: JSON.stringify({ reason, before, after }),
        ipAddress: request.ip,
        barbershopId: shopId,
      },
    });
  }

  private async notify(
    title: string,
    message: string,
    shopId: string,
    action: string,
    client?: Pick<AppTx, "adminNotification">
  ) {
    await adminAccountActionsControllerRepository.recordAdminNotification(client, {
      data: {
        type: "ACCOUNT_ACTION",
        title: title.slice(0, 200),
        message: message.slice(0, 2000),
        metadata: JSON.stringify({ shopId, action }),
      },
    });
  }

  private idAndReason(request: FastifyRequest) {
    const { id } = adminAccountIdParamsSchema.parse(request.params);
    const { reason } = adminAccountReasonSchema.parse(request.body);
    return { id, reason };
  }

  async suspend(request: FastifyRequest, reply: FastifyReply) {
    const { id, reason } = this.idAndReason(request);
    const shop = await this.loadShop(id);
    if (!shop.active) throw new AppError("Conta já está suspensa", 409);

    await adminAccountActionsControllerRepository.updateBarbershopForSuspend(id);
    await invalidateSubscriptionCache(id);
    await this.audit(request, "ACCOUNT_SUSPEND", id, reason, { active: true }, { active: false });
    await this.notify(`Conta suspensa — ${shop.name}`, reason, id, "suspend");
    return reply.status(200).send({ success: true, data: { id, active: false } });
  }

  async reactivate(request: FastifyRequest, reply: FastifyReply) {
    const { id, reason } = this.idAndReason(request);
    const shop = await this.loadShop(id);
    if (shop.active) throw new AppError("Conta já está ativa", 409);

    await adminAccountActionsControllerRepository.updateBarbershopForReactivate(id);
    await invalidateSubscriptionCache(id);
    await this.audit(
      request,
      "ACCOUNT_REACTIVATE",
      id,
      reason,
      { active: false },
      { active: true }
    );
    return reply.status(200).send({ success: true, data: { id, active: true } });
  }

  async approve(request: FastifyRequest, reply: FastifyReply) {
    const { id, reason } = this.idAndReason(request);
    const shop = await this.loadShop(id);
    if (shop.approvalStatus === "APPROVED") throw new AppError("Conta já está aprovada", 409);

    await adminAccountActionsControllerRepository.updateBarbershopForApprove(id);
    await this.audit(
      request,
      "ACCOUNT_APPROVE",
      id,
      reason,
      { approvalStatus: shop.approvalStatus },
      { approvalStatus: "APPROVED" }
    );
    return reply.status(200).send({ success: true, data: { id, approvalStatus: "APPROVED" } });
  }

  async reject(request: FastifyRequest, reply: FastifyReply) {
    const { id, reason } = this.idAndReason(request);
    const shop = await this.loadShop(id);
    if (shop.approvalStatus === "REJECTED") throw new AppError("Conta já está rejeitada", 409);

    await adminAccountActionsControllerRepository.updateBarbershopForReject(id, reason);
    await this.audit(
      request,
      "ACCOUNT_REJECT",
      id,
      reason,
      { approvalStatus: shop.approvalStatus },
      { approvalStatus: "REJECTED" }
    );
    await this.notify(`Conta rejeitada — ${shop.name}`, reason, id, "reject");
    return reply.status(200).send({ success: true, data: { id, approvalStatus: "REJECTED" } });
  }

  async extendTrial(request: FastifyRequest, reply: FastifyReply) {
    const { id } = adminAccountIdParamsSchema.parse(request.params);
    const { reason, days } = adminAccountExtendTrialSchema.parse(request.body);
    const shop = await this.loadShop(id);

    const newEnd = await runTransaction(
      async (tx) => {
        const subscription = await tx.subscription.findUnique({ where: { barbershopId: id } });
        if (!subscription) throw new AppError("Salão sem assinatura registrada", 409);
        if (subscription.status !== "TRIALING") {
          throw new AppError("Só é possível estender assinaturas em trial", 409);
        }
        const now = new Date();
        const calendarEnd = new Date(shop.createdAt);
        calendarEnd.setDate(calendarEnd.getDate() + TRIAL_DAYS);
        const trialEnd = effectiveTrialEnd(subscription, calendarEnd);
        const base = trialEnd > now ? trialEnd : now;
        const endDate = new Date(base.getTime() + days * DAY_MS);
        await tx.subscription.update({ where: { id: subscription.id }, data: { endDate } });
        await this.audit(
          request,
          "ACCOUNT_EXTEND_TRIAL",
          id,
          reason,
          { endDate: subscription.endDate?.toISOString() ?? null },
          { endDate: endDate.toISOString() },
          tx
        );
        await this.notify(
          `Trial estendido — ${shop.name}`,
          `${reason} (+${days} dias)`,
          id,
          "extend-trial",
          tx
        );
        return endDate;
      },
      { isolationLevel: "Serializable" }
    );
    await invalidateSubscriptionCache(id);
    return reply.status(200).send({ success: true, data: { id, endDate: newEnd.toISOString() } });
  }

  async changePlan(request: FastifyRequest, reply: FastifyReply) {
    const { id } = adminAccountIdParamsSchema.parse(request.params);
    const { reason, planId } = adminAccountChangePlanSchema.parse(request.body);
    const shop = await this.loadShop(id);

    const plan = await adminAccountActionsControllerRepository.findPlan(planId);
    if (!plan || !plan.active) throw new AppError("Plano indisponível", 400);

    const subscription =
      await adminAccountActionsControllerRepository.findSubscriptionForChangePlan(id);
    if (!subscription) throw new AppError("Salão sem assinatura registrada", 409);
    if (subscription.planId === planId) throw new AppError("Salão já está neste plano", 409);

    await adminAccountActionsControllerRepository.updateSubscriptionForChangePlan(
      subscription.id,
      planId
    );
    await this.audit(
      request,
      "ACCOUNT_CHANGE_PLAN",
      id,
      reason,
      { planId: subscription.planId },
      { planId }
    );
    await this.notify(
      `Plano alterado — ${shop.name}`,
      `${reason} (plano: ${plan.name})`,
      id,
      "change-plan"
    );
    return reply.status(200).send({ success: true, data: { id, planId, planName: plan.name } });
  }

  async grantPlan(request: FastifyRequest, reply: FastifyReply) {
    const { id } = adminAccountIdParamsSchema.parse(request.params);
    const { reason, planId } = adminAccountChangePlanSchema.parse(request.body);
    const shop = await this.loadShop(id);
    const grantedBy = request.user?.id;
    if (!grantedBy) throw new AppError("Usuário não autenticado", 401);

    const result = await runTransaction(
      async (tx) => {
        const plan = await tx.plan.findUnique({ where: { id: planId } });
        if (!plan || !plan.active) throw new AppError("Plano indisponível", 400);

        const previous = await tx.adminPlanGrant.findUnique({ where: { barbershopId: id } });
        if (previous && !previous.revokedAt) {
          throw new AppError("A conta já possui uma cortesia ativa", 409);
        }

        const grantedAt = new Date();
        await tx.adminPlanGrant.upsert({
          where: { barbershopId: id },
          create: { barbershopId: id, planId, reason, grantedBy },
          update: {
            planId,
            reason,
            grantedBy,
            grantedAt,
            revokedBy: null,
            revokedAt: null,
            revokeReason: null,
          },
        });

        await this.audit(
          request,
          "ACCOUNT_GRANT_PLAN",
          id,
          reason,
          { planGrant: previous ? { planId: previous.planId, active: false } : null },
          { planGrant: { planId, active: true } },
          tx
        );
        await this.notify(
          `Plano concedido — ${shop.name}`,
          `${reason} (plano: ${plan.name}; cortesia sem cobrança)`,
          id,
          "grant-plan",
          tx
        );

        return { planId, planName: plan.name, grantedAt };
      },
      { isolationLevel: "Serializable" }
    );

    await invalidateSubscriptionCache(id);
    return reply.status(200).send({ success: true, data: { id, ...result } });
  }

  async revokePlan(request: FastifyRequest, reply: FastifyReply) {
    const { id, reason } = this.idAndReason(request);
    const shop = await this.loadShop(id);
    const revokedBy = request.user?.id;
    if (!revokedBy) throw new AppError("Usuário não autenticado", 401);

    const result = await runTransaction(
      async (tx) => {
        const grant = await tx.adminPlanGrant.findUnique({
          where: { barbershopId: id },
          include: { plan: { select: { name: true } } },
        });
        if (!grant || grant.revokedAt) {
          throw new AppError("A conta não possui cortesia ativa", 409);
        }

        const revokedAt = new Date();
        await tx.adminPlanGrant.update({
          where: { id: grant.id },
          data: { revokedBy, revokedAt, revokeReason: reason },
        });
        await this.audit(
          request,
          "ACCOUNT_REVOKE_PLAN",
          id,
          reason,
          { planGrant: { planId: grant.planId, active: true } },
          { planGrant: { planId: grant.planId, active: false } },
          tx
        );
        await this.notify(
          `Cortesia removida — ${shop.name}`,
          `${reason} (plano: ${grant.plan.name})`,
          id,
          "revoke-plan",
          tx
        );

        return { planId: grant.planId, planName: grant.plan.name, revokedAt };
      },
      { isolationLevel: "Serializable" }
    );

    await invalidateSubscriptionCache(id);
    return reply.status(200).send({ success: true, data: { id, ...result } });
  }

  async block(request: FastifyRequest, reply: FastifyReply) {
    const { id, reason } = this.idAndReason(request);
    const shop = await this.loadShop(id);
    if (!shop.cnpj) {
      throw new AppError("Salão sem CNPJ — use Suspender para inativar a conta", 400);
    }

    const cnpj = shop.cnpj;
    const userId = request.user?.id;
    await runTransaction(async (tx: AppTx) => {
      await tx.barbershop.update({
        where: { id },
        data: { active: false, approvalStatus: "REJECTED", rejectionReason: reason },
      });
      const existing = await tx.blockedEntity.findFirst({
        where: { type: "CNPJ", value: cnpj, isActive: true },
      });
      if (!existing) {
        await tx.blockedEntity.create({
          data: {
            type: "CNPJ",
            value: cnpj,
            reason: reason.slice(0, 500),
            barbershopId: id,
            blockedBy: userId,
          },
        });
      }
    });

    await invalidateSubscriptionCache(id);
    await this.audit(
      request,
      "ACCOUNT_BLOCK",
      id,
      reason,
      { active: shop.active, approvalStatus: shop.approvalStatus },
      { active: false, approvalStatus: "REJECTED" }
    );
    await this.notify(`Conta bloqueada — ${shop.name}`, reason, id, "block");
    return reply.status(200).send({ success: true, data: { id, active: false, cnpj } });
  }

  async notifyOwner(request: FastifyRequest, reply: FastifyReply) {
    const { id, reason } = this.idAndReason(request);
    const shop = await this.loadShop(id);

    await adminAccountActionsControllerRepository.createAdminNotificationForNotifyOwner({
      shopName: shop.name,
      reason,
      id,
    });
    await this.audit(request, "ACCOUNT_NOTIFY", id, reason, null, null);
    return reply.status(201).send({ success: true, data: { id, notified: true } });
  }

  async impersonate(request: FastifyRequest, reply: FastifyReply) {
    const { id, reason } = this.idAndReason(request);
    const shop = await this.loadShop(id);
    if (!shop.active) throw new AppError("Conta inativa não pode ser acessada", 409);

    const owner = await adminAccountActionsControllerRepository.findUserForImpersonate(id);
    if (!owner) throw new AppError("Sem dono ativo para acessar esta conta", 409);
    if (owner.role === "MASTER_ADMIN")
      throw new AppError("Acesso ao master nunca é impersonado", 409);

    const accessToken = sign(
      {
        role: owner.role,
        barbershopId: owner.barbershopId ?? undefined,
        imp: true,
        impBy: request.user?.id,
      },
      auth.secret as Secret,
      { subject: owner.id, expiresIn: IMPERSONATION_TTL_SECONDS }
    );

    await this.audit(request, "ACCOUNT_IMPERSONATE", id, reason, null, null);
    await this.notify(`Acesso temporário — ${shop.name}`, reason, id, "impersonate");

    return reply.status(200).send({
      success: true,
      data: {
        accessToken,
        expiresIn: IMPERSONATION_TTL_SECONDS,
        user: {
          id: owner.id,
          name: owner.name,
          email: owner.email,
          role: owner.role,
          barbershopId: owner.barbershopId ?? undefined,
          avatarUrl: owner.avatarUrl ?? undefined,
        },
        shop: { id: shop.id, name: shop.name },
      },
    });
  }
}
