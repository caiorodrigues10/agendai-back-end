import { plansControllerRepository } from "@/modules/plans/infra/persistence/plansControllerRepository";
import { FastifyRequest, FastifyReply } from "fastify";

import { AppError } from "@/shared/errors/AppError";
import { createPlanSchema, updatePlanSchema } from "@/modules/plans/schemas/planSchemas";

export class PlansController {
  async list(request: FastifyRequest, reply: FastifyReply) {
    const { all } = request.query as { all?: string };
    const onlyActive = all !== "true";

    const plans = await plansControllerRepository.listPlanForList(
      onlyActive ? { active: true } : {}
    );

    return reply.send({ success: true, data: plans });
  }

  async get(request: FastifyRequest, reply: FastifyReply) {
    const { id } = request.params as { id: string };

    const plan = await plansControllerRepository.findPlanForGet({ id });

    if (!plan) throw new AppError("Plano não encontrado", 404);

    return reply.send({ success: true, data: plan });
  }

  async create(request: FastifyRequest, reply: FastifyReply) {
    const data = createPlanSchema.parse(request.body);

    const plan = await plansControllerRepository.createPlanForCreate(data);

    if (request.user) {
      await plansControllerRepository.createAuditLogForCreate({
        userId: request.user.id,
        action: "CREATE_PLAN",
        resource: "Plan",
        resourceId: plan.id,
        details: JSON.stringify(data),
        ipAddress: request.ip,
      });
    }

    return reply.status(201).send({ success: true, data: plan });
  }

  async update(request: FastifyRequest, reply: FastifyReply) {
    const { id } = request.params as { id: string };
    const data = updatePlanSchema.parse(request.body);

    const existing = await plansControllerRepository.findPlanForUpdate(id);
    if (!existing) throw new AppError("Plano não encontrado", 404);

    const plan = await plansControllerRepository.updatePlanForUpdate({ where: { id }, data });

    // Corrigido: auditLog faltava no update
    if (request.user) {
      await plansControllerRepository.createAuditLogForUpdate({
        userId: request.user.id,
        action: "UPDATE_PLAN",
        resource: "Plan",
        resourceId: id,
        details: JSON.stringify(data),
        ipAddress: request.ip,
      });
    }

    return reply.send({ success: true, data: plan });
  }

  async deactivate(request: FastifyRequest, reply: FastifyReply) {
    const { id } = request.params as { id: string };

    const existing = await plansControllerRepository.findPlanForDeactivate(id);
    if (!existing) throw new AppError("Plano não encontrado", 404);

    await plansControllerRepository.updatePlanForDeactivate(id);

    const activeCount = await plansControllerRepository.countSubscriptionForDeactivate(id);

    if (request.user) {
      await plansControllerRepository.createAuditLogForDeactivate({
        userId: request.user.id,
        action: "DEACTIVATE_PLAN",
        resource: "Plan",
        resourceId: id,
        ipAddress: request.ip,
      });
    }

    return reply.send({
      success: true,
      message: "Plano desativado com sucesso.",
      data: {
        activeSubscriptionsRemaining: activeCount,
        info:
          activeCount > 0
            ? `${activeCount} salão(ões) ainda usam este plano até o vencimento. Após isso precisarão assinar um novo.`
            : "Nenhum salão ativo neste plano.",
      },
    });
  }
}
