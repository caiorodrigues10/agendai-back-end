import { profileControllerRepository } from "@/modules/users/infra/persistence/profileControllerRepository";
import { FastifyReply, FastifyRequest } from "fastify";
import { inject, injectable } from "tsyringe";

import { AppError } from "@/shared/errors/AppError";
import { IHashProvider } from "@/shared/container/providers/HashProvider/IHashProvider";
import { z } from "zod";
import {
  buildNewPasswordSchema,
  NEW_PASSWORD_MAX_LENGTH,
} from "@/modules/auth/schemas/passwordPolicy";

/** Perfil do usuário: e-mail e troca de senha (a senha nova segue a política). */
export const profileSchema = z
  .object({
    email: z.string().email().max(100).optional(),
    currentPassword: z.string().min(1).optional(),
    newPassword: buildNewPasswordSchema(NEW_PASSWORD_MAX_LENGTH).optional(),
  })
  .refine((data) => !data.newPassword || data.currentPassword, {
    message: "A senha atual é obrigatória para trocar a senha",
    path: ["currentPassword"],
  });

@injectable()
export class ProfileController {
  constructor(@inject("HashProvider") private hashProvider: IHashProvider) {}

  async update(request: FastifyRequest, reply: FastifyReply) {
    const userId = request.user!.id;
    const data = profileSchema.parse(request.body);
    const current = await profileControllerRepository.findCurrent({ id: userId });
    if (!current) throw new AppError("Usuário não encontrado", 404);

    if (data.email && data.email.toLowerCase() !== current.email.toLowerCase()) {
      const duplicate = await profileControllerRepository.findDuplicate({
        email: { equals: data.email.toLowerCase(), mode: "insensitive" },
        id: { not: userId },
      });
      if (duplicate) throw new AppError("E-mail já está em uso", 400);
    }

    let password: string | undefined;
    if (data.newPassword) {
      const valid = await this.hashProvider.compare(data.currentPassword!, current.password);
      if (!valid) throw new AppError("Senha atual inválida", 400);
      password = await this.hashProvider.hash(data.newPassword);
    }

    const updated = await profileControllerRepository.updateUserForUpdate({
      where: { id: userId },
      data: {
        ...(data.email ? { email: data.email.trim().toLowerCase() } : {}),
        ...(password ? { password } : {}),
      },
    });
    return reply.send({ success: true, data: updated });
  }
}
