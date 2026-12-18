import type { Prisma } from "@prisma/client";
import { prisma } from "@/libs/prismaClient";

export const createTicketRepository = {
  createTicket(data: NonNullable<Prisma.TicketCreateArgs["data"]>) {
    return prisma.ticket.create({
      data,
      select: {
        id: true,
        protocol: true,
        title: true,
        description: true,
        channel: true,
        category: true,
        priority: true,
        status: true,
        barbershopId: true,
        createdAt: true,
        createdBy: { select: { id: true, name: true } },
      },
    });
  },
  createAuditLog({
    dataCreatedById,
    ticketId,
    protocol,
    dataTitle,
    ticketBarbershopId,
  }: {
    dataCreatedById: string;
    ticketId: string;
    protocol: string;
    dataTitle: string;
    ticketBarbershopId: string | null;
  }) {
    return prisma.auditLog.create({
      data: {
        userId: dataCreatedById,
        action: "CREATE_TICKET",
        resource: "Ticket",
        resourceId: ticketId,
        details: JSON.stringify({ protocol, title: dataTitle }),
        barbershopId: ticketBarbershopId,
      },
    });
  },
};
