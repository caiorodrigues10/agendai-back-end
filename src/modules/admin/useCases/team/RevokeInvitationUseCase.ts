import { revokeInvitationRepository } from "@/modules/admin/infra/persistence/revokeInvitationRepository";
import { AppError } from "@/shared/errors/AppError";

export class RevokeInvitationUseCase {
  async execute(data: { invitationId: string; performedById: string }) {
    const { invitationId } = data;

    const invitation =
      await revokeInvitationRepository.findInternalInvitationForInvitation(invitationId);

    if (!invitation) {
      throw new AppError("Convite não encontrado", 404);
    }

    if (invitation.status !== "PENDING") {
      throw new AppError("Apenas convites pendentes podem ser revogados", 409);
    }

    await revokeInvitationRepository.updateInternalInvitation(invitationId);

    return { success: true };
  }
}
