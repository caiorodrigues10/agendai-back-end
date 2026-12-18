import { createTicketRepository } from "@/modules/admin/infra/persistence/createTicketRepository";
import type { TicketPriority, TicketChannel, TicketCategory } from "@prisma/client";
import { randomBytes } from "node:crypto";

function generateProtocol(): string {
  const ts = Date.now().toString(36).toUpperCase();
  const rand = randomBytes(3).toString("hex").toUpperCase();
  return `AG-${ts}-${rand}`;
}

export class CreateTicketUseCase {
  async execute(data: {
    title: string;
    description: string;
    barbershopId?: string | null;
    channel?: TicketChannel;
    category?: TicketCategory;
    priority?: TicketPriority;
    createdById: string;
  }) {
    const protocol = generateProtocol();

    const ticket = await createTicketRepository.createTicket({
      protocol,
      title: data.title,
      description: data.description,
      barbershopId: data.barbershopId ?? null,
      channel: data.channel ?? "OTHER",
      category: data.category ?? "QUESTION",
      priority: data.priority ?? "NORMAL",
      status: "OPEN",
      createdById: data.createdById,
    });

    // Audit log
    await createTicketRepository.createAuditLog({
      dataCreatedById: data.createdById,
      ticketId: ticket.id,
      protocol,
      dataTitle: data.title,
      ticketBarbershopId: ticket.barbershopId,
    });

    return ticket;
  }
}
