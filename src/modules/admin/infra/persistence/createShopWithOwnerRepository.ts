import { prisma } from "@/libs/prismaClient";

export const createShopWithOwnerRepository = {
  findUserForEmailTaken(ownerEmail: string) {
    return prisma.user.findFirst({
      where: { email: ownerEmail, deletedAt: null },
      select: { id: true },
    });
  },
  findPlan(planId: string) {
    return prisma.plan.findFirst({
      where: { id: planId, active: true },
      select: { id: true },
    });
  },
  createAuditLog({
    actorId,
    shopId,
    name,
    whatsapp,
    cnpj,
    actorIp,
  }: {
    actorId: string;
    shopId: string;
    name: string;
    whatsapp: string;
    cnpj: string | null | undefined;
    actorIp: string | undefined;
  }) {
    return prisma.auditLog.create({
      data: {
        userId: actorId,
        action: "CREATE_BARBERSHOP",
        resource: "Barbershop",
        resourceId: shopId,
        details: JSON.stringify({ name, whatsapp, cnpj }),
        ipAddress: actorIp,
        barbershopId: shopId,
      },
    });
  },
  recordOwnerCreation({
    actorId,
    ownerId,
    ownerEmail,
    shopId,
    actorIp,
  }: {
    actorId: string;
    ownerId: string;
    ownerEmail: string;
    shopId: string;
    actorIp: string | undefined;
  }) {
    return prisma.auditLog.create({
      data: {
        userId: actorId,
        action: "CREATE_SHOP_OWNER",
        resource: "User",
        resourceId: ownerId,
        details: JSON.stringify({ ownerId, email: ownerEmail, barbershopId: shopId }),
        ipAddress: actorIp,
        barbershopId: shopId,
      },
    });
  },
  recordSubscriptionCreation({
    actorId,
    shopId,
    inputPlanId,
    trialEnd,
    actorIp,
  }: {
    actorId: string;
    shopId: string;
    inputPlanId: string;
    trialEnd: Date;
    actorIp: string | undefined;
  }) {
    return prisma.auditLog.create({
      data: {
        userId: actorId,
        action: "CREATE_SHOP_SUBSCRIPTION",
        resource: "Subscription",
        resourceId: shopId,
        details: JSON.stringify({
          planId: inputPlanId,
          status: "TRIALING",
          trialEnd: trialEnd.toISOString(),
        }),
        ipAddress: actorIp,
        barbershopId: shopId,
      },
    });
  },
  recordOwnerInvitation({
    actorId,
    shopId,
    ownerId,
    actorIp,
  }: {
    actorId: string;
    shopId: string;
    ownerId: string;
    actorIp: string | undefined;
  }) {
    return prisma.auditLog.create({
      data: {
        userId: actorId,
        action: "OWNER_INVITE_SEND",
        resource: "OwnerInvite",
        resourceId: shopId,
        details: JSON.stringify({ ownerId, barbershopId: shopId }),
        ipAddress: actorIp,
        barbershopId: shopId,
      },
    });
  },
  createAdminNotification({
    shopName,
    owner,
    inviteSent,
    shopId,
    ownerId,
  }: {
    shopName: string;
    owner: { name: string; email: string } | undefined;
    inviteSent: boolean;
    shopId: string;
    ownerId: string | undefined;
  }) {
    return prisma.adminNotification.create({
      data: {
        type: "ACCOUNT_ACTION",
        title: `Novo salão: ${shopName}`,
        message: owner
          ? `Salão criado com dono ${owner.email}${inviteSent ? " (convite enviado)" : " (convite não enviado — reenviar pelo detalhe)"}.`
          : "Salão criado sem dono vinculado.",
        metadata: JSON.stringify({ barbershopId: shopId, ownerId: ownerId ?? null, inviteSent }),
      },
    });
  },
};
