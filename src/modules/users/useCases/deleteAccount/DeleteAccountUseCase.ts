import { runTransaction } from "@/shared/infra/persistence/transactions";
import { deleteAccountRepository } from "@/modules/users/infra/persistence/deleteAccountRepository";
import { inject, injectable } from "tsyringe";

import { AppError } from "@/shared/errors/AppError";
import { IHashProvider } from "@/shared/container/providers/HashProvider/IHashProvider";
import { createAuditLog } from "@/shared/services/auditLogService";
import { purgeBarbershop } from "@/modules/users/infra/persistence/purgeBarbershop";

export interface IDeleteAccountDTO {
  userId: string;
  password: string;
}

@injectable()
export class DeleteAccountUseCase {
  constructor(
    @inject("HashProvider")
    private hashProvider: IHashProvider
  ) {}

  async execute(data: IDeleteAccountDTO) {
    const user = await deleteAccountRepository.findUser(data.userId);

    if (!user) {
      throw new AppError("Usuário não encontrado", 404);
    }

    if (!user.active || user.deletedAt) {
      throw new AppError("Conta já foi excluída", 400);
    }

    const passwordOk = await this.hashProvider.compare(data.password, user.password);
    if (!passwordOk) {
      throw new AppError("Senha incorreta", 401);
    }

    if (user.role === "OWNER" && user.barbershopId) {
      await purgeBarbershop(user.barbershopId);
      return { success: true, message: "Conta excluída com sucesso" };
    }

    const now = new Date();
    const deletedEmail = `deleted-${user.id}@agendai.local`;

    await runTransaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: {
          name: "Usuário Excluído",
          email: deletedEmail,
          cpf: null,
          googleSub: null,
          active: false,
          deletedAt: now,
        },
      });

      await createAuditLog({
        userId: user.id,
        action: "ACCOUNT_DELETED",
        resource: "User",
        resourceId: user.id,
        details: JSON.stringify({ barbershopId: user.barbershopId }),
      });
    });

    return { success: true, message: "Conta excluída com sucesso" };
  }
}
