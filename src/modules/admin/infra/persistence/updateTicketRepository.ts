import { prisma } from "@/libs/prismaClient";

export const updateTicketRepository = {
  findTicket(ticketId: string) {
    return prisma.ticket.findUnique({
      where: { id: ticketId },
      select: {
        id: true,
        status: true,
        priority: true,
        assignedToId: true,
        category: true,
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
