import type { Prisma } from "@prisma/client";
import { prisma } from "@/libs/prismaClient";

export const listTicketsRepository = {
  listTicket({
    where,
    skip,
    limit,
  }: {
    where: Prisma.TicketWhereInput;
    skip: number;
    limit: number;
  }) {
    return prisma.ticket.findMany({
      where,
      select: {
        id: true,
        protocol: true,
        title: true,
        channel: true,
        category: true,
        priority: true,
        status: true,
        barbershopId: true,
        createdAt: true,
        updatedAt: true,
        resolvedAt: true,
        createdBy: { select: { id: true, name: true, email: true } },
        assignedTo: { select: { id: true, name: true } },
        barbershop: { select: { id: true, name: true } },
        _count: { select: { comments: true, history: true, tasks: true } },
      },
      orderBy: [{ priority: "desc" }, { createdAt: "desc" }],
      skip,
      take: limit,
    });
  },
  countTicket(where: Prisma.TicketWhereInput) {
    return prisma.ticket.count({ where });
  },
};
