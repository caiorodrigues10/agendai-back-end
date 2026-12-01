import type { FastifyReply, FastifyRequest } from "fastify";
import { AppError } from "@/shared/errors/AppError";
import { PromotionUseCases, type PromotionActor } from "./promotionUseCases";
import {
  createPromotionSchema,
  updatePromotionSchema,
  listPromotionsQuerySchema,
} from "./promotionSchema";

function actorOf(request: FastifyRequest): PromotionActor {
  const user = request.user!;
  return {
    userId: user.id,
    role: user.role,
    barbershopId: user.barbershopId ?? null,
  };
}

export class PromotionController {
  private useCases = new PromotionUseCases();

  async list(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { barbershopId } = request.params as { barbershopId: string };
    const query = listPromotionsQuerySchema.parse(request.query ?? {});
    const promotions = await this.useCases.list(actorOf(request), barbershopId, query);
    reply.send({ success: true, data: promotions });
  }

  async get(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { barbershopId, id } = request.params as { barbershopId: string; id: string };
    const promotion = await this.useCases.get(actorOf(request), barbershopId, id);
    reply.send({ success: true, data: promotion });
  }

  async create(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { barbershopId } = request.params as { barbershopId: string };
    const body = createPromotionSchema.parse(request.body);
    const promotion = await this.useCases.create(actorOf(request), barbershopId, body);
    reply.status(201).send({ success: true, data: promotion });
  }

  async update(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { barbershopId, id } = request.params as { barbershopId: string; id: string };
    const body = updatePromotionSchema.parse(request.body);
    const promotion = await this.useCases.update(actorOf(request), barbershopId, id, body);
    reply.send({ success: true, data: promotion });
  }

  async activate(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { barbershopId, id } = request.params as { barbershopId: string; id: string };
    const promotion = await this.useCases.setState(actorOf(request), barbershopId, id, "ACTIVE");
    reply.send({ success: true, data: promotion });
  }

  async pause(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { barbershopId, id } = request.params as { barbershopId: string; id: string };
    const promotion = await this.useCases.setState(actorOf(request), barbershopId, id, "PAUSED");
    reply.send({ success: true, data: promotion });
  }

  async duplicate(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { barbershopId, id } = request.params as { barbershopId: string; id: string };
    const promotion = await this.useCases.duplicate(actorOf(request), barbershopId, id);
    reply.status(201).send({ success: true, data: promotion });
  }

  async remove(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { barbershopId, id } = request.params as { barbershopId: string; id: string };
    await this.useCases.remove(actorOf(request), barbershopId, id);
    reply.send({ success: true, data: { id } });
  }

  async listUsages(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const { barbershopId, id } = request.params as { barbershopId: string; id: string };
    const usages = await this.useCases.listUsages(actorOf(request), barbershopId, id);
    if (!usages) throw new AppError("Promoção não encontrada", 404);
    reply.send({ success: true, data: usages });
  }
}
