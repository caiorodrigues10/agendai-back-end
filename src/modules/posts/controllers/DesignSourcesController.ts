import type { FastifyRequest, FastifyReply } from "fastify";
import { prisma } from "@/libs/prismaClient";
import { AppError } from "@/shared/errors/AppError";
import { isAdvertisingRestricted } from "@/shared/segments/advertising";
import { toCents, fromCents } from "@/modules/pricingEngine/money";

/** Garante que o staff autenticado pode operar posts desta barbearia. */
function assertSameBarbershop(
  user: { role: string; barbershopId?: string },
  barbershopId: string
) {
  if (user.role === "MASTER_ADMIN") return;
  if (user.barbershopId !== barbershopId) {
    throw new AppError("Acesso negado: post não pertence ao seu salão", 403);
  }
}

/**
 * Fontes do post (Design v3): os dados que o dono pode transformar em
 * conteúdo comercial — serviços, combos e promoções.
 *
 * O preço vem do **servidor** (catálogo), nunca do editor. Para segmentos com
 * publicidade restrita (`advertisingRestricted`, ex.: LAW_FIRM) combos e
 * promoções **não** são devolvidos — o bloco comercial é removido pelo gate.
 *
 * A rota vive dentro do scope de Posts: com `POSTS_ENABLED=false` ela
 * responde 404 (sem tocar banco) — ver `postsDisabledGuard`.
 */
export class DesignSourcesController {
  async list(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const barbershopId = (request.query as { barbershopId?: string })?.barbershopId;
    if (!barbershopId) throw new AppError("barbershopId é obrigatório", 400);
    assertSameBarbershop(request.user!, barbershopId);

    const shop = await prisma.barbershop.findUnique({
      where: { id: barbershopId },
      select: { businessSegment: true },
    });
    if (!shop) throw new AppError("Barbearia não encontrada", 404);
    const advertisingRestricted = isAdvertisingRestricted(shop.businessSegment);

    const [services, combos, promotions] = await Promise.all([
      prisma.service.findMany({
        where: { barbershopId, active: true },
        select: {
          id: true,
          name: true,
          price: true,
          avgTimeMinutes: true,
          icon: true,
        },
        orderBy: { name: "asc" },
        take: 50,
      }),
      advertisingRestricted
        ? Promise.resolve([])
        : prisma.serviceCombo.findMany({
            where: { barbershopId, deletedAt: null, isActive: true },
            select: {
              id: true,
              name: true,
              description: true,
              comboPrice: true,
              discountPercent: true,
              validUntil: true,
              items: {
                select: {
                  service: { select: { id: true, name: true, price: true } },
                },
                orderBy: { sortOrder: "asc" },
              },
            },
            orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
            take: 30,
          }),
      advertisingRestricted
        ? Promise.resolve([])
        : prisma.voucher.findMany({
            where: {
              barbershopId,
              deletedAt: null,
              isActive: true,
              OR: [{ state: "ACTIVE" }, { state: null }],
            },
            select: {
              id: true,
              name: true,
              description: true,
              code: true,
              type: true,
              value: true,
              endAt: true,
            },
            orderBy: { createdAt: "desc" },
            take: 30,
          }),
    ]);

    const now = new Date();

    const comboSources = combos.map((combo) => {
      const listPriceCents = combo.items.reduce(
        (acc, item) => acc + toCents(item.service.price),
        0
      );
      const priceCents =
        combo.discountPercent !== null && combo.discountPercent !== undefined
          ? listPriceCents - Math.round((listPriceCents * combo.discountPercent) / 100)
          : toCents(combo.comboPrice);
      const finalPriceCents = Math.max(priceCents, 0);
      return {
        id: combo.id,
        name: combo.name,
        description: combo.description,
        listPrice: fromCents(listPriceCents),
        price: fromCents(finalPriceCents),
        savings: fromCents(Math.max(listPriceCents - finalPriceCents, 0)),
        validUntil: combo.validUntil ? combo.validUntil.toISOString() : null,
        services: combo.items.map((item) => ({
          id: item.service.id,
          name: item.service.name,
          price: item.service.price,
        })),
      };
    });

    const promotionSources = promotions.map((promo) => {
      const value = Number(promo.value);
      const expired = promo.endAt.getTime() < now.getTime();
      const base = {
        id: promo.id,
        name: promo.name ?? promo.description ?? promo.code ?? "Promoção",
        code: promo.code,
        description: promo.description,
        type: promo.type === "FIXED" ? "money" : "percent",
        value,
        endsAt: promo.endAt.toISOString(),
        expired,
      };
      if (promo.type === "FIXED") {
        return { ...base, kind: "money" as const, amount: value, promoLabel: "de desconto" };
      }
      return { ...base, kind: "percent" as const, percent: value, promoLabel: "de desconto" };
    });

    return reply.send({
      success: true,
      data: {
        advertisingRestricted,
        services: services.map((service) => ({
          id: service.id,
          name: service.name,
          price: service.price,
          durationMinutes: service.avgTimeMinutes,
          icon: service.icon,
        })),
        combos: comboSources,
        promotions: promotionSources,
      },
    });
  }
}
