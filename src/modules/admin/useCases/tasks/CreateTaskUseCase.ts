import { createTaskRepository } from "@/modules/admin/infra/persistence/createTaskRepository";
import type { TicketPriority } from "@prisma/client";

export class CreateTaskUseCase {
  async execute(data: {
    title: string;
    description?: string;
    priority?: TicketPriority;
    assignedToId?: string | null;
    dueDate?: string;
    barbershopId?: string | null;
    ticketId?: string | null;
    createdById: string;
  }) {
    const task = await createTaskRepository.createTask({
      title: data.title,
      description: data.description ?? null,
      priority: data.priority ?? "NORMAL",
      assignedToId: data.assignedToId ?? null,
      dueDate: data.dueDate ? new Date(data.dueDate) : null,
      barbershopId: data.barbershopId ?? null,
      ticketId: data.ticketId ?? null,
      createdById: data.createdById,
    });

    await createTaskRepository.createAuditLog({
      dataCreatedById: data.createdById,
      taskId: task.id,
      dataTitle: data.title,
      taskBarbershopId: task.barbershopId,
    });

    return task;
  }
}
