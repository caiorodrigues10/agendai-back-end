import { addTaskCommentRepository } from "@/modules/admin/infra/persistence/addTaskCommentRepository";
import { AppError } from "@/shared/errors/AppError";

export class AddTaskCommentUseCase {
  async execute(data: { taskId: string; authorId: string; text: string }) {
    const { taskId, authorId, text } = data;

    const task = await addTaskCommentRepository.findTask(taskId);

    if (!task) {
      throw new AppError("Tarefa não encontrada", 404);
    }

    const comment = await addTaskCommentRepository.createTaskCommentForComment({
      taskId,
      authorId,
      text,
    });

    return comment;
  }
}
