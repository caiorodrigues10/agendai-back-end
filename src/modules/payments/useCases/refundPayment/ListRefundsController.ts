import { Prisma } from "@prisma/client";
import { listRefundsControllerRepository } from "@/modules/payments/infra/persistence/listRefundsControllerRepository";
import { FastifyRequest, FastifyReply } from "fastify";

export class ListRefundsController {
  async handle(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const {
      barbershopId,
      page = "1",
      limit = "20",
    } = request.query as {
      barbershopId?: string;
      page?: string;
      limit?: string;
    };

    const parsedPage = Math.max(1, Number(page) || 1);
    const parsedLimit = Math.max(1, Math.min(Number(limit) || 20, 100));

    const where: Prisma.RefundWhereInput = {};
    if (barbershopId) {
      where.barbershopId = barbershopId;
    }

    const [refunds, total] = await Promise.all([
      listRefundsControllerRepository.listRefund({ where, parsedPage, parsedLimit }),
      listRefundsControllerRepository.countRefund(where),
    ]);

    return reply.send({
      success: true,
      data: refunds,
      meta: {
        total,
        page: parsedPage,
        limit: parsedLimit,
        totalPages: Math.ceil(total / parsedLimit),
      },
    });
  }
}
