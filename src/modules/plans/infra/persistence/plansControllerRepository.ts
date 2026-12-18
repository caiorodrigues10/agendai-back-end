import type { Prisma } from "@prisma/client";
import { prisma } from "@/libs/prismaClient";

const planSelect = {
  id: true,
  name: true,
  description: true,
  price: true,
  billingCycle: true,
  maxEmployees: true,
  hasDashboard: true,
  tierKey: true,
  features: true,
  active: true,
  createdAt: true,
} as const;

export const plansControllerRepository = {
  listPlanForList(where: NonNullable<Prisma.PlanFindManyArgs["where"]>) {
    return prisma.plan.findMany({ where, orderBy: { price: "asc" }, select: planSelect });
  },
  findPlanForGet(where: NonNullable<Prisma.PlanFindUniqueArgs["where"]>) {
    return prisma.plan.findUnique({ where, select: planSelect });
  },
  createPlanForCreate(data: NonNullable<Prisma.PlanCreateArgs["data"]>) {
    return prisma.plan.create({ data, select: planSelect });
  },
  createAuditLogForCreate(data: NonNullable<Prisma.AuditLogCreateArgs["data"]>) {
    return prisma.auditLog.create({ data });
  },
  findPlanForUpdate(id: string) {
    return prisma.plan.findUnique({ where: { id } });
  },
  updatePlanForUpdate({
    where,
    data,
  }: {
    where: NonNullable<Prisma.PlanUpdateArgs["where"]>;
    data: NonNullable<Prisma.PlanUpdateArgs["data"]>;
  }) {
    return prisma.plan.update({ where, data, select: planSelect });
  },
  createAuditLogForUpdate(data: NonNullable<Prisma.AuditLogCreateArgs["data"]>) {
    return prisma.auditLog.create({ data });
  },
  findPlanForDeactivate(id: string) {
    return prisma.plan.findUnique({ where: { id } });
  },
  updatePlanForDeactivate(id: string) {
    return prisma.plan.update({ where: { id }, data: { active: false } });
  },
  countSubscriptionForDeactivate(id: string) {
    return prisma.subscription.count({
      where: {
        planId: id,
        status: { in: ["TRIALING", "ACTIVE", "PAST_DUE"] },
      },
    });
  },
  createAuditLogForDeactivate(data: NonNullable<Prisma.AuditLogCreateArgs["data"]>) {
    return prisma.auditLog.create({ data });
  },
};
