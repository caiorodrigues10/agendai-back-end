import { resendInvitationRepository } from "@/modules/admin/infra/persistence/resendInvitationRepository";
import { BRAND_NAME } from "@/config/brand";
import { randomBytes, createHash } from "node:crypto";
import { AppError } from "@/shared/errors/AppError";

import { enqueueEmail } from "@/shared/infra/queue/emailQueue";
import { getFrontendUrl } from "@/shared/constants/env";

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export class ResendInvitationUseCase {
  async execute(data: { invitationId: string; performedById: string }) {
    const { invitationId } = data;

    const invitation =
      await resendInvitationRepository.findInternalInvitationForInvitation(invitationId);

    if (!invitation) {
      throw new AppError("Convite não encontrado", 404);
    }

    if (invitation.status !== "PENDING") {
      throw new AppError("Apenas convites pendentes podem ser reenviados", 409);
    }

    // Revoke old and create new
    await resendInvitationRepository.updateInternalInvitation(invitationId);

    const rawToken = randomBytes(32).toString("hex");
    const tokenHash = hashToken(rawToken);

    const expiresAt = new Date();
    expiresAt.setHours(expiresAt.getHours() + 48);

    const newInvitation = await resendInvitationRepository.createInternalInvitationForNewInvitation(
      {
        invitationEmail: invitation.email,
        invitationInvitedById: invitation.invitedById,
        invitation,
        tokenHash,
        expiresAt,
      }
    );

    const inviteUrl = `${getFrontendUrl()}/master/accept-invitation?token=${rawToken}`;

    await enqueueEmail({
      kind: "welcome_staff",
      staffName: invitation.email.split("@")[0],
      barbershopName: BRAND_NAME,
      email: invitation.email,
      inviteUrl,
      deduplicationKey: `internal-invite-resend:${newInvitation.id}`,
    }).catch(() => {});

    return { invitation: newInvitation };
  }
}
