import { prisma } from "@/libs/prismaClient";

export const addTaskCommentRepository = {
  findTask(taskId: string) {
    return prisma.task.findUnique({
      where: { id: taskId },
      select: { id: true },
    });
  },
  createTaskCommentForComment({
    taskId,
    authorId,
    text,
  }: {
    taskId: string;
    authorId: string;
    text: string;
  }) {
    return prisma.taskComment.create({
      data: { taskId, authorId, text },
      select: {
        id: true,
        text: true,
        createdAt: true,
        author: { select: { id: true, name: true, avatarUrl: true } },
      },
    });
  },
};
