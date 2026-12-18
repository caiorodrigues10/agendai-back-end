import { adminNotificationControllerRepository } from "@/modules/admin/infra/persistence/adminNotificationControllerRepository";
import type { Prisma, AdminNotificationType } from "@prisma/client";
import { FastifyRequest, FastifyReply } from "fastify";

import { AppError } from "@/shared/errors/AppError";

export class AdminNotificationController {
  /** GET /admin/notifications */
  async list(request: FastifyRequest, reply: FastifyReply) {
    const {
      page = "1",
      limit = "20",
      read,
      type,
    } = request.query as {
      page?: string;
      limit?: string;
      read?: string;
      type?: AdminNotificationType;
    };

    const skip = (Number(page) - 1) * Number(limit);
    const take = Math.min(Number(limit), 100);

    const where: Prisma.AdminNotificationWhereInput = {};
    if (read !== undefined) where.read = read === "true";
    if (type) where.type = type;

    const [data, total, unreadCount] = await Promise.all([
      adminNotificationControllerRepository.listAdminNotificationForList({ where, skip, take }),
      adminNotificationControllerRepository.countTotal(where),
      adminNotificationControllerRepository.countUnread(),
    ]);

    return reply.send({
      success: true,
      data,
      meta: {
        total,
        page: Number(page),
        limit: take,
        totalPages: Math.ceil(total / take),
        unreadCount,
      },
    });
  }

  /** GET /admin/notifications/unread-count */
  async unreadCount(request: FastifyRequest, reply: FastifyReply) {
    const count =
      await adminNotificationControllerRepository.countAdminNotificationForUnreadCount();
    return reply.send({ success: true, data: { count } });
  }

  /** PATCH /admin/notifications/read-all */
  async markAllRead(request: FastifyRequest, reply: FastifyReply) {
    const { count } =
      await adminNotificationControllerRepository.updateAllAdminNotificationForMarkAllRead();
    return reply.send({ success: true, message: `${count} notificações marcadas como lidas.` });
  }

  /** PATCH /admin/notifications/:id/read */
  async markRead(request: FastifyRequest, reply: FastifyReply) {
    const { id } = request.params as { id: string };
    const notification =
      await adminNotificationControllerRepository.findAdminNotificationForMarkRead(id);
    if (!notification) throw new AppError("Notificação não encontrada", 404);

    const updated =
      await adminNotificationControllerRepository.updateAdminNotificationForMarkRead(id);

    return reply.send({ success: true, data: updated });
  }
}
