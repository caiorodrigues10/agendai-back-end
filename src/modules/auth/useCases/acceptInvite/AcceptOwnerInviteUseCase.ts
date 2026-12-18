import { runTransaction, type AppTx } from "@/shared/infra/persistence/transactions";
import { acceptOwnerInviteRepository } from "@/modules/auth/infra/persistence/acceptOwnerInviteRepository";
import { inject, injectable } from "tsyringe";

import { AppError } from "@/shared/errors/AppError";
import { IHashProvider } from "@/shared/container/providers/HashProvider/IHashProvider";
import { hashInviteToken } from "@/shared/utils/tokenHash";

/** Mensagem única: não revela se o token existe, expirou ou já foi usado. */
const INVALID_MESSAGE = "Link inválido ou expirado. Solicite um novo convite.";

@injectable()
export class AcceptOwnerInviteUseCase {
  constructor(
    @inject("HashProvider")
    private hashProvider: IHashProvider
  ) {}

  async execute(token: string, newPassword: string): Promise<{ message: string }> {
    const tokenHash = hashInviteToken(token);

    const invite = await acceptOwnerInviteRepository.findOwnerInviteForInvite(tokenHash);
    if (!invite || invite.status !== "PENDING" || invite.expiresAt < new Date()) {
      throw new AppError(INVALID_MESSAGE, 400, undefined, "INVITE_INVALID");
    }

    const passwordHash = await this.hashProvider.hash(newPassword);

    // Uso único atômico: a revogação/aceite acontece dentro da transação junto
    // com a troca de senha; se falhar, tudo é desfeito (invite continua PENDING).
    const ownerId = await runTransaction(async (tx: AppTx) => {
      const claimed = await tx.ownerInvite.updateMany({
        where: {
          id: invite.id,
          status: "PENDING",
          expiresAt: { gt: new Date() },
        },
        data: { status: "ACCEPTED", acceptedAt: new Date() },
      });
      if (claimed.count === 0) {
        throw new AppError(INVALID_MESSAGE, 400, undefined, "INVITE_INVALID");
      }

      const ownerUser = await tx.user.findFirst({
        where: {
          email: invite.email,
          barbershopId: invite.barbershopId,
          deletedAt: null,
        },
        select: { id: true },
      });
      if (!ownerUser) {
        throw new AppError(INVALID_MESSAGE, 400, undefined, "INVITE_INVALID");
      }

      await tx.user.update({
        where: { id: ownerUser.id },
        data: { password: passwordHash, emailVerified: true, active: true },
      });

      return ownerUser.id;
    });

    try {
      await acceptOwnerInviteRepository.createAuditLog({
        ownerId,
        inviteId: invite.id,
        inviteBarbershopId: invite.barbershopId,
      });
    } catch {
      // Aceite já concluído: falha de auditoria não vira erro para o usuário.
    }

    return { message: "Senha definida com sucesso" };
  }
}
