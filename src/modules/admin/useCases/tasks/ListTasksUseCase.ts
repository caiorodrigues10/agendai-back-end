import { listTasksRepository } from "@/modules/admin/infra/persistence/listTasksRepository";
import type { Prisma, TaskStatus, TicketPriority } from "@prisma/client";

export class ListTasksUseCase {
  async execute(params: {
    page?: number;
    limit?: number;
    search?: string;
    status?: TaskStatus;
    priority?: TicketPriority;
    assignedToId?: string;
    barbershopId?: string;
    ticketId?: string;
    dueBefore?: string;
    dueAfter?: string;
  }) {
    const { page = 1, limit = 25, search, ...filters } = params;
    const skip = (page - 1) * limit;

    const where: Prisma.TaskWhereInput = {};

    if (search) {
      where.OR = [
        { title: { contains: search, mode: "insensitive" } },
        { description: { contains: search, mode: "insensitive" } },
      ];
    }

    if (filters.status) where.status = filters.status;
    if (filters.priority) where.priority = filters.priority;
    if (filters.assignedToId) where.assignedToId = filters.assignedToId;
    if (filters.barbershopId) where.barbershopId = filters.barbershopId;
    if (filters.ticketId) where.ticketId = filters.ticketId;

    if (filters.dueBefore || filters.dueAfter) {
      where.dueDate = {};
      if (filters.dueBefore) where.dueDate.lte = new Date(filters.dueBefore);
      if (filters.dueAfter) where.dueDate.gte = new Date(filters.dueAfter);
    }

    const [tasks, total] = await Promise.all([
      listTasksRepository.listTask({ where, skip, limit }),
      listTasksRepository.countTask(where),
    ]);

    return {
      data: tasks,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }
}
