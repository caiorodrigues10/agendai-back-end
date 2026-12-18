import type { Prisma } from "@prisma/client";
import { prisma } from "@/libs/prismaClient";

export const listTasksRepository = {
  listTask({ where, skip, limit }: { where: Prisma.TaskWhereInput; skip: number; limit: number }) {
    return prisma.task.findMany({
      where,
      select: {
        id: true,
        title: true,
        status: true,
        priority: true,
        dueDate: true,
        barbershopId: true,
        ticketId: true,
        createdAt: true,
        updatedAt: true,
        completedAt: true,
        createdBy: { select: { id: true, name: true } },
        assignedTo: { select: { id: true, name: true } },
        barbershop: { select: { id: true, name: true } },
        ticket: { select: { id: true, protocol: true, title: true } },
        _count: { select: { comments: true, history: true } },
      },
      orderBy: [{ priority: "desc" }, { dueDate: "asc" }, { createdAt: "desc" }],
      skip,
      take: limit,
    });
  },
  countTask(where: Prisma.TaskWhereInput) {
    return prisma.task.count({ where });
  },
};
