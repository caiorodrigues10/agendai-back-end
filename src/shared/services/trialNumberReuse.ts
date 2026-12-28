import { prisma } from "@/libs/prismaClient";
import { TRIAL_DAYS } from "@/shared/constants/subscription";
import { normalizeWhatsAppPhone } from "@/shared/services/evolutionApiService";
import { requestContext } from "@/shared/infra/http/requestContext";
import { subscriptionGrantsAccess } from "@/shared/utils/subscriptionAccess";

/** Mesmo número com ou sem DDI e nono dígito. */
const phoneKey = (phone: string | null | undefined) =>
  (normalizeWhatsAppPhone(phone ?? "") || "").replace(/^(55\d{2})9(\d{8})$/, "$1$2");

const trialEndOf = (createdAt: Date) => {
  const end = new Date(createdAt);
  end.setDate(end.getDate() + TRIAL_DAYS);
  return end;
};

const select = {
  id: true,
  createdAt: true,
  whatsapp: true,
  adminPlanGrant: { select: { revokedAt: true } },
  subscriptions: {
    select: { status: true, endDate: true, asaasCreditCardToken: true },
    orderBy: { createdAt: "desc" },
    take: 1,
  },
} as const;

/**
 * O salão está só no teste grátis com um número que já venceu em outra conta?
 * Nesse caso o robô exige um plano pago. Quem paga ou tem plano liberado passa.
 */
export async function isReusedTrialNumber(barbershopId: string, now = new Date()): Promise<boolean> {
  // Sem filtro de salão: a comparação precisa enxergar as outras contas.
  return requestContext.run({ barbershopId: "" }, async () => {
    const shop = await prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: {
        ...select,
        extraWhatsappNumbers: { select: { normalizedPhone: true } },
        salonBot: { select: { ownerPhone: true } },
      },
    });
    if (!shop) return false;
    if (shop.adminPlanGrant && !shop.adminPlanGrant.revokedAt) return false;

    const sub = shop.subscriptions?.[0];
    const current = !sub?.endDate || sub.endDate > now;
    const paid =
      (sub?.status === "ACTIVE" && current) ||
      (sub?.status === "CANCELED" && !!sub.endDate && sub.endDate > now && sub.endDate > trialEndOf(shop.createdAt));
    if (paid) return false;

    const keys = new Set(
      [shop.whatsapp, shop.salonBot?.ownerPhone, ...(shop.extraWhatsappNumbers ?? []).map((n) => n.normalizedPhone)]
        .map(phoneKey)
        .filter(Boolean)
    );
    if (!keys.size) return false;

    const older = await prisma.barbershop.findMany({
      where: {
        id: { not: barbershopId },
        createdAt: { lt: shop.createdAt },
        // Os 4 últimos dígitos acham o número mesmo se gravado com máscara.
        OR: [...keys].map((key) => ({ whatsapp: { endsWith: key.slice(-4) } })),
      },
      select,
    });
    return older.some(
      (other) =>
        keys.has(phoneKey(other.whatsapp)) &&
        !(other.adminPlanGrant && !other.adminPlanGrant.revokedAt) &&
        !subscriptionGrantsAccess(other.subscriptions[0], now, trialEndOf(other.createdAt)).allowed
    );
  });
}
