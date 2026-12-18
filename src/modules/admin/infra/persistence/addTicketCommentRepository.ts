import { prisma } from "@/libs/prismaClient";

export const addTicketCommentRepository = {
  findTicket(ticketId: string) {
    return prisma.ticket.findUnique({
      where: { id: ticketId },
      select: { id: true },
    });
  },
  createTicketCommentForComment({
    ticketId,
    authorId,
    text,
  }: {
    ticketId: string;
    authorId: string;
    text: string;
  }) {
    return prisma.ticketComment.create({
      data: { ticketId, authorId, text },
      select: {
        id: true,
        text: true,
        createdAt: true,
        author: { select: { id: true, name: true, avatarUrl: true } },
      },
    });
  },
};
