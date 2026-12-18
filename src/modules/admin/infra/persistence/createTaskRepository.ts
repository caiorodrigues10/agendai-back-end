import type { Prisma } from "@prisma/client";
import { prisma } from "@/libs/prismaClient";

export const createTaskRepository = {
  createTask(data: NonNullable<Prisma.TaskCreateArgs["data"]>) {
    return prisma.task.create({
      data,
      select: {
        id: true,
        title: true,
        description: true,
        status: true,
        priority: true,
        dueDate: true,
        barbershopId: true,
        ticketId: true,
        createdAt: true,
        createdBy: { select: { id: true, name: true } },
        assignedTo: { select: { id: true, name: true } },
      },
    });
  },
  createAuditLog({
    dataCreatedById,
    taskId,
    dataTitle,
    taskBarbershopId,
  }: {
    dataCreatedById: string;
    taskId: string;
    dataTitle: string;
    taskBarbershopId: string | null;
  }) {
    return prisma.auditLog.create({
      data: {
        userId: dataCreatedById,
        action: "CREATE_TASK",
        resource: "Task",
        resourceId: taskId,
        details: JSON.stringify({ title: dataTitle }),
        barbershopId: taskBarbershopId,
      },
    });
  },
};
