import { getTicketRepository } from "@/modules/admin/infra/persistence/getTicketRepository";
import { AppError } from "@/shared/errors/AppError";

export class GetTicketUseCase {
  async execute(ticketId: string) {
    const ticket = await getTicketRepository.findTicket(ticketId);

    if (!ticket) {
      throw new AppError("Chamado não encontrado", 404);
    }

    return ticket;
  }
}
