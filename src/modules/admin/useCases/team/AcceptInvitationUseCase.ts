import { runTransaction } from "@/shared/infra/persistence/transactions";
import { acceptInvitationRepository } from "@/modules/admin/infra/persistence/acceptInvitationRepository";
import { createHash } from "node:crypto";
import { AppError } from "@/shared/errors/AppError";

import { container } from "tsyringe";
import { IHashProvider } from "@/shared/container/providers/HashProvider/IHashProvider";

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export class AcceptInvitationUseCase {
  async execute(data: { token: string; name: string; password: string }) {
    const { token, name, password } = data;

    const tokenHash = hashToken(token);

    const invitation =
      await acceptInvitationRepository.findInternalInvitationForInvitation(tokenHash);

    if (!invitation) {
      throw new AppError("Convite não encontrado ou já utilizado", 404);
    }

    if (new Date() > invitation.expiresAt) {
      await acceptInvitationRepository.updateInternalInvitation(invitation.id);
      throw new AppError("Convite expirado. Solicite um novo convite.", 410);
    }

    // Check if user already exists
    const existingUser = await acceptInvitationRepository.findUser(invitation.email);

    if (existingUser) {
      throw new AppError("Este e-mail já possui uma conta. Faça login.", 409);
    }

    const hashProvider = container.resolve<IHashProvider>("HashProvider");
    const hashedPassword = await hashProvider.hash(password);

    const user = await runTransaction(async (tx) => {
      const accepted = await tx.internalInvitation.updateMany({
        where: { id: invitation.id, status: "PENDING" },
        data: { status: "ACCEPTED", acceptedAt: new Date() },
      });

      if (accepted.count !== 1) {
        throw new AppError("Convite não encontrado ou já utilizado", 404);
      }

      return tx.user.create({
        data: {
          name,
          email: invitation.email,
          password: hashedPassword,
          role: invitation.role,
          permissions: invitation.permissions,
          active: true,
          emailVerified: true,
        },
        select: { id: true, name: true, email: true, role: true, permissions: true },
      });
    });

    return user;
  }
}
