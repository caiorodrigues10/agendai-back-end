import type { Prisma } from "@prisma/client";
import { prisma, type AppTx } from "@/libs/prismaClient";

export const adminAccountActionsControllerRepository = {
  findBarbershopForLoadShop(id: string) {
    return prisma.barbershop.findUnique({ where: { id } });
  },
  updateBarbershopForSuspend(id: string) {
    return prisma.barbershop.update({ where: { id }, data: { active: false } });
  },
  updateBarbershopForReactivate(id: string) {
    return prisma.barbershop.update({ where: { id }, data: { active: true } });
  },
  updateBarbershopForApprove(id: string) {
    return prisma.barbershop.update({
      where: { id },
      data: { approvalStatus: "APPROVED", rejectionReason: null },
    });
  },
  updateBarbershopForReject(id: string, reason: string) {
    return prisma.barbershop.update({
      where: { id },
      data: { approvalStatus: "REJECTED", rejectionReason: reason },
    });
  },
  findPlan(planId: string) {
    return prisma.plan.findUnique({ where: { id: planId } });
  },
  findSubscriptionForChangePlan(id: string) {
    return prisma.subscription.findUnique({ where: { barbershopId: id } });
  },
  updateSubscriptionForChangePlan(subscriptionId: string, planId: string) {
    return prisma.subscription.update({ where: { id: subscriptionId }, data: { planId } });
  },
  createAdminNotificationForNotifyOwner({
    shopName,
    reason,
    id,
  }: {
    shopName: string;
    reason: string;
    id: string;
  }) {
    return prisma.adminNotification.create({
      data: {
        type: "ACCOUNT_ACTION",
        title: `Comunicado — ${shopName}`.slice(0, 200),
        message: reason.slice(0, 2000),
        metadata: JSON.stringify({ shopId: id, action: "notify" }),
      },
    });
  },
  findUserForImpersonate(id: string) {
    return prisma.user.findFirst({
      where: { barbershopId: id, role: "OWNER", active: true, deletedAt: null },
      orderBy: { createdAt: "asc" },
    });
  },
  recordAuditLog(client: Pick<AppTx, "auditLog"> | undefined, args: Prisma.AuditLogCreateArgs) {
    return (client ?? prisma).auditLog.create(args);
  },
  recordAdminNotification(
    client: Pick<AppTx, "adminNotification"> | undefined,
    args: Prisma.AdminNotificationCreateArgs
  ) {
    return (client ?? prisma).adminNotification.create(args);
  },
};
