import { prisma } from "@/libs/prismaClient";

export const updateTaskRepository = {
  findTask(taskId: string) {
    return prisma.task.findUnique({
      where: { id: taskId },
      select: {
        id: true,
        status: true,
        priority: true,
        assignedToId: true,
        title: true,
        description: true,
        dueDate: true,
        version: true,
        barbershopId: true,
      },
    });
  },
  findUserForAssignee(updatesAssignedToId: string) {
    return prisma.user.findUnique({
      where: { id: updatesAssignedToId },
      select: { id: true, active: true, role: true },
    });
  },
};
