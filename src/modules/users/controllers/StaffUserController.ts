import {
  staffUserControllerRepository,
  publicSelect,
} from "@/modules/users/infra/persistence/staffUserControllerRepository";
import { FastifyRequest, FastifyReply } from "fastify";
import { container } from "tsyringe";

import { AppError } from "@/shared/errors/AppError";
import { staffUpdateUserSchema, listTeamQuerySchema, reorderTeamSchema } from "../schemas/userSchemas";
import type { IHashProvider } from "@/shared/container/providers/HashProvider/IHashProvider";
import { assertCpfNotBlocked } from "@/shared/services/blockedEntityService";
import { revokeAllSessionsForUser } from "@/modules/auth/services/userSessionService";
import { resolveStaffPhone } from "../staffPhone";
import { ListTeamUseCase } from "../useCases/listTeam/ListTeamUseCase";
import { buildPaginationMeta } from "@/shared/utils/pagination";

/**
 * Gestão de equipe pelo OWNER (escopada à própria barbearia).
 * MASTER_ADMIN pode informar ?barbershopId= para operar qualquer salão.
 */
export class StaffUserController {
  private resolveBarbershopId(request: FastifyRequest): string {
    const user = request.user!;
    const { barbershopId } = request.query as { barbershopId?: string };

    if (user.role === "MASTER_ADMIN") {
      if (!barbershopId) throw new AppError("barbershopId é obrigatório para MASTER_ADMIN", 400);
      return barbershopId;
    }
    if (!user.barbershopId) {
      throw new AppError("Usuário não vinculado a nenhum salão", 400);
    }
    // OWNER não pode operar outro salão
    if (barbershopId && barbershopId !== user.barbershopId) {
      throw new AppError("Acesso negado: você não pertence a este salão", 403);
    }
    return user.barbershopId;
  }

  /** Garante que o usuário-alvo pertence ao salão do solicitante. */
  private async findScopedUser(request: FastifyRequest, id: string) {
    const user = request.user!;
    const target = await staffUserControllerRepository.findUser(id, publicSelect);
    if (!target) throw new AppError("Usuário não encontrado", 404);

    if (user.role !== "MASTER_ADMIN" && target.barbershopId !== user.barbershopId) {
      throw new AppError("Acesso negado: usuário não pertence ao seu salão", 403);
    }
    return target;
  }

  async list(request: FastifyRequest, reply: FastifyReply) {
    const user = request.user!;
    // O salão vem do contexto (sessão do OWNER ou ?barbershopId= do
    // MASTER_ADMIN); nenhum filtro da query consegue trocar o salão.
    const barbershopId = this.resolveBarbershopId(request);
    const query = listTeamQuerySchema.parse(request.query);

    const useCase = container.resolve(ListTeamUseCase);
    const result = await useCase.execute(barbershopId, query, user);

    // `data` continua sendo o array de membros (o front depende disso) e a
    // paginação vem no `meta`.
    return reply.status(200).send({
      success: true,
      data: result.data,
      meta: buildPaginationMeta(result.total, query.page, query.limit),
    });
  }

  async update(request: FastifyRequest, reply: FastifyReply) {
    const { id } = request.params as { id: string };
    const requester = request.user!;
    const target = await this.findScopedUser(request, id);

    const parsed = staffUpdateUserSchema.parse(request.body);
    const { name, email, role, active, avatarUrl, permissions, cpf, password } = parsed;
    const rawPhone = parsed.phone;

    // OWNER não mexe nos dados de outro proprietário (cada dono edita o próprio perfil).
    const touchesIdentity = Boolean(name || email || cpf || password || rawPhone);
    if (
      requester.role === "OWNER" &&
      target.role === "OWNER" &&
      target.id !== requester.id &&
      touchesIdentity
    ) {
      throw new AppError("Você não pode alterar os dados de outro proprietário", 403);
    }
    // OWNER não pode rebaixar/alterar outro OWNER (evita golpe de acesso)
    if (
      requester.role === "OWNER" &&
      target.role === "OWNER" &&
      target.id !== requester.id &&
      role
    ) {
      throw new AppError("Você não pode alterar o papel de outro proprietário", 403);
    }

    if (email) {
      const emailInUse = await staffUserControllerRepository.findUserForUpdate(email, id);
      if (emailInUse) throw new AppError("E-mail já está em uso", 400);
    }

    if (cpf) {
      await assertCpfNotBlocked(cpf);
      const cpfInUse = await staffUserControllerRepository.findUserByCpf(cpf, id);
      if (cpfInUse) throw new AppError("CPF já cadastrado", 400);
    }

    const phone = rawPhone ? await resolveStaffPhone(rawPhone, id) : undefined;

    const passwordHash = password
      ? await container.resolve<IHashProvider>("HashProvider").hash(password)
      : undefined;

    const updated = await staffUserControllerRepository.updateUserForUpdate({
      where: { id },
      data: {
        ...(name && { name }),
        ...(email && { email }),
        ...(role && { role }),
        ...(active !== undefined && { active }),
        ...(avatarUrl !== undefined && { avatarUrl }),
        ...(permissions !== undefined && { permissions }),
        ...(cpf && { cpf }),
        ...(phone && { phone }),
        ...(passwordHash && { password: passwordHash }),
      },
    });

    // Senha redefinida pelo dono: derruba as sessões antigas do funcionário.
    if (passwordHash) {
      await revokeAllSessionsForUser(id, { revokedById: requester.id, reason: "password-reset-by-owner" }).catch(
        () => undefined,
      );
    }

    return reply.status(200).send({ success: true, data: updated });
  }

  /** Salva a ordem manual da equipe (arrastar e soltar no painel). */
  async reorder(request: FastifyRequest, reply: FastifyReply) {
    const barbershopId = this.resolveBarbershopId(request);
    const { ids } = reorderTeamSchema.parse(request.body);

    if (new Set(ids).size !== ids.length) {
      throw new AppError("Lista de membros com ids repetidos", 400);
    }
    const found = await staffUserControllerRepository.countActiveInShop(barbershopId, ids);
    if (found !== ids.length) {
      throw new AppError("A lista contém membros que não pertencem ao seu salão", 400);
    }

    await staffUserControllerRepository.reorder(ids);
    return reply.status(200).send({ success: true });
  }

  async delete(request: FastifyRequest, reply: FastifyReply) {
    const { id } = request.params as { id: string };
    const requester = request.user!;
    const target = await this.findScopedUser(request, id);

    if (target.id === requester.id) {
      throw new AppError("Você não pode remover a si mesmo", 400);
    }
    if (requester.role === "OWNER" && target.role === "OWNER") {
      throw new AppError("Você não pode remover outro proprietário", 403);
    }

    await staffUserControllerRepository.updateUserForDelete(id);

    return reply.status(200).send({ success: true, message: "Usuário removido com sucesso" });
  }
}
