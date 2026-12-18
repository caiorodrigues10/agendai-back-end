import { addTicketCommentRepository } from "@/modules/admin/infra/persistence/addTicketCommentRepository";
import { AppError } from "@/shared/errors/AppError";

export class AddTicketCommentUseCase {
  async execute(data: { ticketId: string; authorId: string; text: string }) {
    const { ticketId, authorId, text } = data;

    const ticket = await addTicketCommentRepository.findTicket(ticketId);

    if (!ticket) {
      throw new AppError("Chamado não encontrado", 404);
    }

    const comment = await addTicketCommentRepository.createTicketCommentForComment({
      ticketId,
      authorId,
      text,
    });

    return comment;
  }
}
