import type { Prisma } from "@prisma/client";
import { FastifyRequest, FastifyReply } from "fastify";
import { prisma } from "@/libs/prismaClient";
import { AppError } from "@/shared/errors/AppError";
import { hash } from "bcryptjs";
import { isValidCpf, normalizeCpf } from "@/shared/utils/cpfUtils";
import { mapUniqueConstraintError } from "@/shared/utils/prismaErrors";
import { adminCreateUserSchema, adminUpdateUserSchema, adminListUsersQuerySchema } from "../schemas/adminSchemas";

export class AdminUserController {
  /**
   * Invariantes de proteção do master: não rebaixar/desativar a própria
   * conta e não remover (rebaixar/desativar/excluir) o último MASTER_ADMIN
   * ativo da plataforma.
   */
  private async assertNotRemovingLastMaster(
    targetId: string,
    action: "demote" | "deactivate" | "delete",
  ): Promise<void> {
    const target = await prisma.user.findUnique({
      where: { id: targetId },
      select: { role: true, active: true },
    });
    if (!target || target.role !== "MASTER_ADMIN" || !target.active) return;
    const others = await prisma.user.count({
      where: { role: "MASTER_ADMIN", active: true, id: { not: targetId } },
    });
    if (others === 0) {
      const messages = {
        demote: "Não é possível rebaixar o último MASTER_ADMIN ativo.",
        deactivate: "Não é possível desativar o último MASTER_ADMIN ativo.",
        delete: "Não é possível excluir o último MASTER_ADMIN ativo.",
      } as const;
      throw new AppError(messages[action], 400, undefined, "LAST_MASTER_ADMIN");
    }
  }

  async list(request: FastifyRequest, reply: FastifyReply) {
    const { page, limit, role, search, active, barbershopId } = adminListUsersQuerySchema.parse(request.query);

    const skip = (page - 1) * limit;
    const take = limit;

    const where: Prisma.UserWhereInput = {};
    if (role) where.role = role;
    if (active !== undefined) where.active = active === 'true';
    if (barbershopId) where.barbershopId = barbershopId;
    if (search) {
      where.OR = [
        { name: { contains: search, mode: 'insensitive' } },
        { email: { contains: search, mode: 'insensitive' } },
      ];
    }

    const [users, total] = await Promise.all([
      prisma.user.findMany({
        where, skip, take,
        select: {
          id: true, name: true, email: true, role: true,
          active: true, barbershopId: true, cpf: true, createdAt: true,
          barbershop: { select: { name: true } }
        },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.user.count({ where }),
    ]);

    return reply.status(200).send({
      success: true,
      data: users,
      meta: { total, page, limit: take, totalPages: Math.ceil(total / take) },
    });
  }

  async create(request: FastifyRequest, reply: FastifyReply) {
    const parsed = adminCreateUserSchema.parse(request.body);
    const { name, email, password, role, barbershopId, active = true, cpf } = parsed;
    const sanitizedBarbershopId = (barbershopId === "NULL" || !barbershopId) ? null : barbershopId;

    const userExists = await prisma.user.findUnique({ where: { email } });
    if (userExists) throw new AppError("E-mail já está em uso", 400);

    let normalizedCpf: string | null = null;
    if (cpf) {
      if (!isValidCpf(cpf)) throw new AppError("CPF inválido (dígitos verificadores incorretos)", 400);
      normalizedCpf = normalizeCpf(cpf);
      const cpfInUse = await prisma.user.findFirst({ where: { cpf: normalizedCpf } });
      if (cpfInUse) throw new AppError("CPF já cadastrado", 409);
    }

    if (!password) {
      throw new AppError("Senha é obrigatória", 400);
    }
    const passwordHash = await hash(password, 8);

    let user;
    try {
      user = await prisma.user.create({
        data: { name, email, password: passwordHash, role, barbershopId: sanitizedBarbershopId, active, cpf: normalizedCpf },
        select: { id: true, name: true, email: true, role: true, active: true, barbershopId: true, cpf: true }
      });
    } catch (error) {
      throw mapUniqueConstraintError(error) ?? error;
    }

    if (request.user) {
      await prisma.auditLog.create({
        data: {
          userId: request.user.id,
          action: 'CREATE_USER',
          resource: 'User',
          resourceId: user.id,
          details: JSON.stringify({ name, email, role, barbershopId, hasCpf: !!cpf }),
          ipAddress: request.ip,
          barbershopId: user.barbershopId,
        },
      });
    }

    return reply.status(201).send({ success: true, data: user });
  }

  async update(request: FastifyRequest, reply: FastifyReply) {
    const { id } = request.params as { id: string };
    const parsed = adminUpdateUserSchema.parse(request.body);
    const { name, email, role, active, barbershopId, cpf } = parsed;

    const isSelf = request.user?.id === id;
    if (isSelf) {
      if (role !== undefined && role !== request.user?.role) {
        throw new AppError("Você não pode alterar o próprio papel.", 400, undefined, "SELF_ROLE_CHANGE");
      }
      if (active === false) {
        throw new AppError("Você não pode desativar a própria conta.", 400, undefined, "SELF_DEACTIVATE");
      }
    }
    const wantsDemote = role !== undefined && role !== "MASTER_ADMIN";
    const wantsDeactivate = active === false;
    if (wantsDemote || wantsDeactivate) {
      await this.assertNotRemovingLastMaster(id, wantsDeactivate ? "deactivate" : "demote");
    }
    const sanitizedBarbershopId = (barbershopId === "NULL" || !barbershopId) ? null : barbershopId;

    let normalizedCpf: string | null | undefined = undefined;
    if (cpf !== undefined) {
      if (cpf === null || cpf === "") {
        normalizedCpf = null;
      } else {
        if (!isValidCpf(cpf)) throw new AppError("CPF inválido (dígitos verificadores incorretos)", 400);
        normalizedCpf = normalizeCpf(cpf);
        const cpfInUse = await prisma.user.findFirst({ where: { cpf: normalizedCpf, id: { not: id } } });
        if (cpfInUse) throw new AppError("CPF já cadastrado por outro usuário", 409);
      }
    }

    let user;
    try {
      user = await prisma.user.update({
        where: { id },
        data: {
          ...(name && { name }),
          ...(email && { email }),
          ...(role && { role }),
          ...(active !== undefined && { active }),
          ...(barbershopId !== undefined && { barbershopId: sanitizedBarbershopId }),
          ...(normalizedCpf !== undefined && { cpf: normalizedCpf })
        },
        select: { id: true, name: true, email: true, role: true, active: true, cpf: true, barbershopId: true }
      });
    } catch (error) {
      throw mapUniqueConstraintError(error) ?? error;
    }

    if (request.user) {
      await prisma.auditLog.create({
        data: {
          userId: request.user.id,
          action: 'UPDATE_USER',
          resource: 'User',
          resourceId: id,
          details: JSON.stringify({ name, email, role, active, hasCpf: !!cpf }),
          ipAddress: request.ip,
          barbershopId: user.barbershopId,
        },
      });
    }

    return reply.status(200).send({ success: true, data: user });
  }

  async delete(request: FastifyRequest, reply: FastifyReply) {
    const { id } = request.params as { id: string };

    if (request.user?.id === id) {
      throw new AppError("Você não pode excluir a própria conta.", 400, undefined, "SELF_DELETE");
    }
    await this.assertNotRemovingLastMaster(id, "delete");

    const deleted = await prisma.user.delete({ where: { id } });

    if (request.user) {
      await prisma.auditLog.create({
        data: {
          userId: request.user.id,
          action: 'DELETE_USER',
          resource: 'User',
          resourceId: id,
          ipAddress: request.ip,
          barbershopId: deleted.barbershopId,
        },
      });
    }

    return reply.status(200).send({ success: true, message: "Usuário deletado com sucesso" });
  }
}