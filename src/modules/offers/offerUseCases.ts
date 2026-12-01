import type { z } from "zod";
import { AppError } from "@/shared/errors/AppError";
import { assertOffersAvailable } from "@/shared/segments/offersPolicy";
import { priceCart } from "@/modules/pricingEngine/pricingEngine";
import {
  appointmentInstant,
  buildPricingRequest,
  loadPricingContext,
} from "@/modules/pricingEngine/pricingService";
import type { PricingChannel, PricingRequestItem } from "@/modules/pricingEngine/types";
import type { pricingPreviewSchema, couponValidationSchema } from "@/modules/pricingEngine/pricingSchema";

type PreviewInput = z.infer<typeof pricingPreviewSchema>;
type CouponInput = z.infer<typeof couponValidationSchema>;

const DEFAULT_TIME = "12:00";

function itemsOf(input: PreviewInput): PricingRequestItem[] {
  return input.items.map((item) => ({
    kind: item.kind,
    refId: item.refId,
    quantity: item.quantity ?? 1,
  }));
}

/**
 * Ofertas públicas do salão (combos e promoções) + cotação de preço.
 *
 * O preço é sempre do servidor: o cliente manda ids e recebe o cálculo.
 */
export class OfferUseCases {
  /**
   * Combos e promoções visíveis na agenda pública.
   *
   * Só entram os que estão **ativos** (não expirados, não esgotados) e, no
   * caso de combo, cujos serviços são todos agendáveis pelo público.
   */
  async listOffers(barbershopId: string, now: Date = new Date()) {
    await assertOffersAvailable(barbershopId);
    const context = await loadPricingContext(barbershopId, { at: now });

    const serviceById = new Map(context.services.map((service) => [service.id, service]));

    const combos = context.combos
      .filter((combo) => combo.active && !combo.deleted)
      .filter((combo) => !combo.validFrom || combo.validFrom.getTime() <= now.getTime())
      .filter((combo) => !combo.validUntil || combo.validUntil.getTime() >= now.getTime())
      .filter((combo) => combo.items.length >= 2)
      .map((combo) => {
        const components = combo.items.map((item) => {
          const service = serviceById.get(item.serviceId);
          return {
            id: item.serviceId,
            name: service?.name ?? "Serviço",
            price: service?.price ?? 0,
            durationMinutes: service?.avgTimeMinutes ?? 0,
          };
        });
        const listPrice = components.reduce((acc, component) => acc + component.price, 0);
        const price =
          combo.discountPercent !== null && combo.discountPercent !== undefined
            ? Math.round(listPrice * (1 - combo.discountPercent / 100) * 100) / 100
            : combo.comboPrice;
        const savings = Math.max(Math.round((listPrice - price) * 100) / 100, 0);
        return {
          id: combo.id,
          name: combo.name,
          description: combo.description,
          listPrice: Math.round(listPrice * 100) / 100,
          price: Math.round(price * 100) / 100,
          savings,
          savingsPercent:
            listPrice > 0 ? Math.round((savings / listPrice) * 1000) / 10 : 0,
          durationMinutes:
            combo.durationMinutes ??
            components.reduce((acc, component) => acc + component.durationMinutes, 0),
          services: components,
          validFrom: combo.validFrom ? combo.validFrom.toISOString() : null,
          validUntil: combo.validUntil ? combo.validUntil.toISOString() : null,
        };
      })
      .filter((combo) => combo.services.every((component) => {
        const service = serviceById.get(component.id);
        return service ? service.publicBookable : false;
      }));

    const promotions = context.promotions
      .filter((promo) => {
        if (promo.deleted) return false;
        const state = promo.state ?? (promo.isActive ? "ACTIVE" : "PAUSED");
        if (state !== "ACTIVE") return false;
        if (now.getTime() > promo.endAt.getTime()) return false;
        if (promo.startAt.getTime() > now.getTime()) return false;
        if (promo.maxUses !== null && promo.usedCount >= promo.maxUses) return false;
        if (promo.channels.length > 0 && !promo.channels.includes("PUBLIC")) return false;
        return true;
      })
      .map((promo) => ({
        id: promo.id,
        name: promo.name,
        code: promo.code,
        type: promo.type,
        value: promo.value,
        scope: promo.scope,
        description: null,
        endsAt: promo.endAt.toISOString(),
      }));

    return { combos, promotions };
  }

  /** Cotação: calcula o preço do carrinho (servidor é a fonte da verdade). */
  async quote(
    barbershopId: string,
    input: PreviewInput,
    options: { channel: PricingChannel; clientId?: string | null; staffId?: string | null }
  ) {
    await assertOffersAvailable(barbershopId);
    const at = appointmentInstant(input.date, input.time);
    const context = await loadPricingContext(barbershopId, {
      at,
      clientId: options.clientId ?? null,
    });
    const request = buildPricingRequest(context, {
      items: itemsOf(input),
      at,
      channel: options.channel,
      couponCode: input.couponCode ?? null,
      staffId: options.staffId ?? null,
      clientId: options.clientId ?? null,
    });
    const result = priceCart(request);

    if (result.errors.length > 0) {
      const first = result.errors[0];
      throw new AppError(first.message, 400, undefined, first.code);
    }

    return {
      ...result,
      lines: result.lines.map((line) => ({
        kind: line.kind,
        refId: line.refId,
        name: line.name,
        quantity: line.quantity,
        unitListPrice: line.unitListPrice,
        listPrice: line.listPrice,
        discountAmount: line.discountAmount,
        finalPrice: line.finalPrice,
        durationMinutes: line.durationMinutes,
        services: line.components.map((component) => ({
          id: component.serviceId,
          name: component.name,
          price: component.listPrice,
          durationMinutes: component.durationMinutes,
        })),
        appliedOffers: line.appliedOffers.map((offer) => ({
          promotionId: offer.promotionId,
          name: offer.promotionName,
          code: offer.promotionCode,
          type: offer.type,
          value: offer.value,
          discount: offer.discount,
        })),
      })),
    };
  }

  /**
   * Valida um cupom. Devolve o desconto previsto para o carrinho (quando
   * informado) ou apenas a validade do cupom.
   */
  async validateCoupon(
    barbershopId: string,
    input: CouponInput,
    options: { clientId?: string | null }
  ) {
    await assertOffersAvailable(barbershopId);
    const code = input.code.trim().toUpperCase();
    const at = appointmentInstant(
      input.date ?? new Date().toISOString().slice(0, 10),
      input.time ?? DEFAULT_TIME
    );
    const context = await loadPricingContext(barbershopId, {
      at,
      clientId: options.clientId ?? null,
    });
    const promotion = context.promotions.find(
      (promo) => (promo.code ?? "").toUpperCase() === code
    );
    if (!promotion) {
      return { valid: false, reason: "Cupom não encontrado", code };
    }

    // Reaproveita o motor para avaliar as condições globais do cupom.
    const probe = priceCart({
      items: [{ kind: 'SERVICE', refId: context.services[0]?.id ?? '' }],
      at,
      channel: 'PUBLIC',
      couponCode: code,
      services: context.services,
      combos: context.combos,
      promotions: [promotion],
      staffId: null,
      clientId: options.clientId ?? null,
    });

    const rejection = probe.rejectedPromotions[0];
    if (rejection) {
      return {
        valid: false,
        reason: rejection.reason,
        code,
        promotionId: promotion.id,
        name: promotion.name,
      };
    }

    const applied = probe.appliedPromotions[0];
    return {
      valid: true,
      reason: null,
      code,
      promotionId: promotion.id,
      name: promotion.name,
      type: promotion.type,
      value: promotion.value,
      discount: applied?.discount ?? 0,
    };
  }
}
