import type { FastifyReply, FastifyRequest } from "fastify";
import { OfferUseCases } from "./offerUseCases";
import {
  couponValidationSchema,
  pricingPreviewSchema,
} from "@/modules/pricingEngine/pricingSchema";

export class OfferController {
  private useCases = new OfferUseCases();

  /** Ofertas visíveis na agenda pública do salão. */
  async list(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { barbershopId } = request.params as { barbershopId: string };
    const offers = await this.useCases.listOffers(barbershopId);
    reply.send({ success: true, data: offers });
  }

  /** Cotação pública: o servidor devolve o preço final do carrinho. */
  async quote(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { barbershopId } = request.params as { barbershopId: string };
    const body = pricingPreviewSchema.parse(request.body);
    const quote = await this.useCases.quote(barbershopId, body, {
      channel: "PUBLIC",
      clientId: null,
      staffId: body.staffId ?? null,
    });
    reply.send({ success: true, data: quote });
  }

  /** Validação de cupom (público). */
  async validateCoupon(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { barbershopId } = request.params as { barbershopId: string };
    const body = couponValidationSchema.parse(request.body);
    const result = await this.useCases.validateCoupon(barbershopId, body, { clientId: null });
    reply.send({ success: true, data: result });
  }
}
