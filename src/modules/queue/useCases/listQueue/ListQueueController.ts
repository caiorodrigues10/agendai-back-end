import { FastifyRequest, FastifyReply } from "fastify";
import { container } from "tsyringe";
import { ListQueueUseCase } from "./ListQueueUseCase";
import { IQueueItemResponseDTO } from "../../dtos/IQueueItemResponseDTO";
import { z } from "zod";

/** Remove dados pessoais sensíveis para a visão pública da fila. */
function toPublicView(items: IQueueItemResponseDTO[], sessionId?: string): IQueueItemResponseDTO[] {
  return items.map((item) => ({
    ...item,
    whatsapp: "",
    customerId:
      sessionId && (item.customerId === sessionId || item.responsibleCustomerId === sessionId)
        ? sessionId
        : "",
    responsibleCustomerId: null,
  }));
}

const ACTIVE_STATUSES = ["WAITING", "IN_CHAIR"] as const;
const ALL_STATUSES = ["WAITING", "IN_CHAIR", "COMPLETED", "CANCELLED"] as const;

function resolveStatuses(status?: string) {
  return status === "all" ? ALL_STATUSES : ACTIVE_STATUSES;
}

export class ListQueueController {
  async handle(request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> {
    const {
      barbershopId,
      sessionId: rawSession,
      status,
    } = request.query as {
      barbershopId?: string;
      sessionId?: string;
      status?: string;
    };
    const historyPage =
      status === "history"
        ? z.coerce
            .number()
            .int()
            .min(1)
            .max(10000)
            .parse((request.query as { page?: string }).page ?? 1)
        : undefined;
    const statuses = historyPage ? (["COMPLETED", "CANCELLED"] as const) : resolveStatuses(status);
    const sessionId =
      typeof rawSession === "string" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawSession)
        ? rawSession
        : undefined;
    const user = request.user;

    // ── Visão pública (cliente sem conta) ────────────────────────────────
    if (!user) {
      if (historyPage)
        return reply
          .code(401)
          .send({ success: false, message: "Entre para consultar o histórico." });
      if (!barbershopId) {
        return reply.status(400).send({
          success: false,
          message: "Informe o barbershopId para consultar a fila",
        });
      }
      const listQueueUseCase = container.resolve(ListQueueUseCase);
      const queue = await listQueueUseCase.execute(barbershopId, { statuses });
      return reply.status(200).send(toPublicView(queue, sessionId));
    }

    // ── Visão staff/admin autenticada ────────────────────────────────────
    // Não-admins só podem ver a fila da própria barbearia
    if (user.role !== "MASTER_ADMIN" && !barbershopId) {
      const resolvedId = user.barbershopId;
      if (!resolvedId) {
        return reply.status(400).send({
          success: false,
          message: "Informe o barbershopId ou vincule seu usuário a um salão",
        });
      }
      const listQueueUseCase = container.resolve(ListQueueUseCase);
      const queue = await listQueueUseCase.execute(resolvedId, { statuses, historyPage });
      return reply.status(200).send(queue);
    }

    if (user.role !== "MASTER_ADMIN" && barbershopId && barbershopId !== user.barbershopId) {
      return reply.status(403).send({
        success: false,
        message: "Acesso negado: você não pertence a este salão",
      });
    }

    const listQueueUseCase = container.resolve(ListQueueUseCase);
    const queue = await listQueueUseCase.execute(barbershopId, { statuses, historyPage });
    return reply.status(200).send(queue);
  }
}
