import type { Role } from "@prisma/client";
import { inviteTeamMemberRepository } from "@/modules/admin/infra/persistence/inviteTeamMemberRepository";
import { BRAND_NAME } from "@/config/brand";
import { randomBytes, createHash } from "node:crypto";
import { AppError } from "@/shared/errors/AppError";

import { enqueueEmail } from "@/shared/infra/queue/emailQueue";
import { getFrontendUrl } from "@/shared/constants/env";
import { INTERNAL_PROFILE_PERMISSIONS } from "../../internalPermissions";

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export class InviteTeamMemberUseCase {
  async execute(data: {
    email: string;
    role?: Role;
    profile?: keyof typeof INTERNAL_PROFILE_PERMISSIONS;
    invitedById: string;
  }) {
    const { email, role = "MASTER_ADMIN", profile = "ADMIN", invitedById } = data;

    // Check if user already exists
    const existingUser = await inviteTeamMemberRepository.findUser(email);

    if (existingUser && existingUser.role === "MASTER_ADMIN" && existingUser.active) {
      throw new AppError("Este e-mail já possui acesso interno", 409);
    }

    // Invalidate any pending invitations for this email
    await inviteTeamMemberRepository.updateAllInternalInvitation(email);

    // Create token and hash
    const rawToken = randomBytes(32).toString("hex");
    const tokenHash = hashToken(rawToken);

    const expiresAt = new Date();
    expiresAt.setHours(expiresAt.getHours() + 48);

    const invitation = await inviteTeamMemberRepository.createInternalInvitationForInvitation({
      email: email.toLowerCase(),
      invitedById,
      role,
      permissions: [...INTERNAL_PROFILE_PERMISSIONS[profile]],
      tokenHash,
      expiresAt,
    });

    // Send invitation email
    const inviteUrl = `${getFrontendUrl()}/master/accept-invitation?token=${rawToken}`;
    const inviter = await inviteTeamMemberRepository.findUserForInviter(invitedById);

    await enqueueEmail({
      kind: "welcome_staff",
      staffName: email.split("@")[0],
      barbershopName: BRAND_NAME,
      email: email.toLowerCase(),
      inviteUrl,
      deduplicationKey: `internal-invite:${invitation.id}`,
    }).catch(() => {});

    return { invitation, rawToken, inviterName: inviter?.name ?? "Administrador" };
  }
}
