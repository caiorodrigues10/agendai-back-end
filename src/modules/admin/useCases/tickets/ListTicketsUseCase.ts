import { listTicketsRepository } from "@/modules/admin/infra/persistence/listTicketsRepository";
import type {
  Prisma,
  TicketStatus,
  TicketPriority,
  TicketChannel,
  TicketCategory,
} from "@prisma/client";

export class ListTicketsUseCase {
  async execute(params: {
    page?: number;
    limit?: number;
    search?: string;
    status?: TicketStatus;
    priority?: TicketPriority;
    assignedToId?: string;
    barbershopId?: string;
    channel?: TicketChannel;
    category?: TicketCategory;
    unassigned?: boolean;
    userId?: string;
  }) {
    const { page = 1, limit = 25, search, ...filters } = params;
    const skip = (page - 1) * limit;

    const where: Prisma.TicketWhereInput = {};

    if (search) {
      where.OR = [
        { protocol: { contains: search, mode: "insensitive" } },
        { title: { contains: search, mode: "insensitive" } },
      ];
    }

    if (filters.status) where.status = filters.status;
    if (filters.priority) where.priority = filters.priority;
    if (filters.assignedToId) where.assignedToId = filters.assignedToId;
    if (filters.barbershopId) where.barbershopId = filters.barbershopId;
    if (filters.channel) where.channel = filters.channel;
    if (filters.category) where.category = filters.category;
    if (filters.unassigned) where.assignedToId = null;

    const [tickets, total] = await Promise.all([
      listTicketsRepository.listTicket({ where, skip, limit }),
      listTicketsRepository.countTicket(where),
    ]);

    return {
      data: tickets,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }
}
