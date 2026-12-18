import { getTaskRepository } from "@/modules/admin/infra/persistence/getTaskRepository";
import { AppError } from "@/shared/errors/AppError";

export class GetTaskUseCase {
  async execute(taskId: string) {
    const task = await getTaskRepository.findTask(taskId);

    if (!task) {
      throw new AppError("Tarefa não encontrada", 404);
    }

    return task;
  }
}
