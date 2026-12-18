import { requestContext } from "@/shared/infra/http/requestContext";
import { prisma } from "@/libs/prismaClient";

export interface BrowserSubscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  userAgent?: string;
}

export async function saveSubscription(userId: string, barbershopId: string, device: BrowserSubscription) {
  const { endpoint, keys, userAgent } = device;
  const data = { barbershopId, ...keys, userAgent };
  // A mesma assinatura pode sobreviver à troca de conta no navegador.
  // A troca de conta pode atravessar salões. Removemos apenas a assinatura do
  // mesmo dispositivo após validar endpoint e ambas as chaves na transação.
  return requestContext.exit(() => prisma.$transaction(async tx => {
    await tx.pushSubscription.deleteMany({ where: { endpoint, userId: { not: userId }, ...keys } });
    return tx.pushSubscription.upsert({
      where: { userId_endpoint: { userId, endpoint } },
      create: { userId, endpoint, ...data },
      update: data,
      select: { id: true },
    });
  }));
}

export function removeSubscription(userId: string, endpoint: string) {
  return prisma.pushSubscription.deleteMany({ where: { userId, endpoint } });
}

export function findShopSubscriptions(
  barbershopId: string,
  device?: { userId: string; endpoint?: string },
  excludeUserId?: string,
) {
  return prisma.pushSubscription.findMany({
    where: {
      barbershopId,
      ...(excludeUserId ? { userId: { not: excludeUserId } } : {}),
      ...(device ? { userId: device.userId, endpoint: device.endpoint } : {}),
    },
    select: { id: true, userId: true, updatedAt: true, endpoint: true, p256dh: true, auth: true },
  });
}

// A conta de um administrador de organização pode ter outra unidade de origem.
// Somente a identidade vinculada a esta assinatura é consultada fora do salão.
// A autorização da unidade ativa é reavaliada antes de qualquer envio.
export function findSubscriberIdentities(barbershopId: string, userIds: string[]) {
  return requestContext.exit(async () => prisma.user.findMany({
    where: {
      id: { in: userIds },
      active: true,
      deletedAt: null,
      pushSubscriptions: { some: { barbershopId } },
    },
    select: { id: true, role: true, barbershopId: true },
  }));
}

// Uma resposta antiga do provedor não deve apagar uma assinatura renovada durante o envio.
export type SubscriptionVersion = { id: string; updatedAt: Date };

export function removeExpiredSubscriptions(versions: SubscriptionVersion[]) {
  return prisma.pushSubscription.deleteMany({ where: { OR: versions } });
}

export function markSubscriptionsUsed(versions: SubscriptionVersion[]) {
  return prisma.pushSubscription.updateMany({ where: { OR: versions }, data: { lastUsedAt: new Date() } });
}
