import { FastifyRequest, FastifyReply } from "fastify";
import { container } from "tsyringe";
import {
  CreateFiadoUseCase,
  GetFiadoUseCase,
  ListFiadosUseCase,
  UpdateFiadoUseCase,
  DeleteFiadoUseCase,
  AddFiadoPaymentUseCase,
  GetFiadoSummaryUseCase,
  ChargeFiadoUseCase,
} from "../useCases/fiadoUseCases";
import {
  createFiadoSchema,
  updateFiadoSchema,
  createFiadoPaymentSchema,
  listFiadoQuerySchema,
  chargeFiadoSchema,
} from "../schemas/fiadoSchemas";
import { AppError } from "@/shared/errors/AppError";
import { buildPaginationMeta } from "@/shared/utils/pagination";
import { resolveBarbershopId } from "@/shared/utils/barbershopScope";
import { getShopTimezone } from "@/modules/financial/ledger/shopTime";

export class FiadoController {
  async charge(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const user = request.user!;
    const { id } = request.params as { id: string };
    const body = chargeFiadoSchema.parse(request.body);
    const useCase = container.resolve(ChargeFiadoUseCase);
    await useCase.execute(id, body, user);
    reply.status(202).send({ success: true, message: "Cobrança enfileirada para envio" });
  }

  async create(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const user = request.user!;
    const body = createFiadoSchema.parse(request.body);

    const barbershopId =
      user.role === "MASTER_ADMIN"
        ? body.barbershopId
        : user.barbershopId;

    if (!barbershopId) {
      throw new AppError("barbershopId é obrigatório", 400);
    }

    const useCase = container.resolve(CreateFiadoUseCase);
    const fiado = await useCase.execute(
      {
        ...body,
        barbershopId,
        createdById: user.id,
      },
      user
    );

    reply.status(201).send({ success: true, data: fiado });
  }

  async get(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const user = request.user!;
    const { id } = request.params as { id: string };

    const useCase = container.resolve(GetFiadoUseCase);
    const fiado = await useCase.execute(id, user);

    reply.send({ success: true, data: fiado });
  }

  async list(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const user = request.user!;
    const query = listFiadoQuerySchema.parse(request.query);

    const barbershopId = resolveBarbershopId(
      user,
      (request.query as { barbershopId?: string }).barbershopId ?? null,
    );
    // O dia civil dos filtros de criação/vencimento é o do salão.
    const timeZone = await getShopTimezone(barbershopId);

    const useCase = container.resolve(ListFiadosUseCase);
    const result = await useCase.execute({ ...query, barbershopId, timeZone }, user);

    reply.send({
      success: true,
      data: result.data,
      meta: buildPaginationMeta(result.total, query.page, query.limit),
    });
  }

  async update(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const user = request.user!;
    const { id } = request.params as { id: string };
    const body = updateFiadoSchema.parse(request.body);

    const useCase = container.resolve(UpdateFiadoUseCase);
    const fiado = await useCase.execute(id, body, user);

    reply.send({ success: true, data: fiado });
  }

  async delete(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const user = request.user!;
    const { id } = request.params as { id: string };

    const useCase = container.resolve(DeleteFiadoUseCase);
    await useCase.execute(id, user);

    reply.status(204).send();
  }

  async addPayment(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const user = request.user!;
    const { id: fiadoId } = request.params as { id: string };
    const body = createFiadoPaymentSchema.parse(request.body);

    const barbershopId =
      user.role === "MASTER_ADMIN"
        ? body.barbershopId
        : user.barbershopId ?? "";

    if (!barbershopId) {
      throw new AppError("barbershopId é obrigatório", 400);
    }

    const useCase = container.resolve(AddFiadoPaymentUseCase);
    const payment = await useCase.execute(
      {
        ...body,
        fiadoId,
        barbershopId,
        registeredById: user.id,
      },
      user
    );

    reply.status(201).send({ success: true, data: payment });
  }

  async summary(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const user = request.user!;

    const barbershopId =
      user.role === "MASTER_ADMIN"
        ? ((request.query as { barbershopId?: string }).barbershopId ?? "")
        : user.barbershopId ?? "";

    if (!barbershopId) {
      throw new AppError("barbershopId é obrigatório", 400);
    }

    const useCase = container.resolve(GetFiadoSummaryUseCase);
    const summary = await useCase.execute(barbershopId, user);

    reply.send({ success: true, data: summary });
  }
}
