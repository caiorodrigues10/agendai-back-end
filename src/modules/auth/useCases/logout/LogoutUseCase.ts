import { logoutRepository } from "@/modules/auth/infra/persistence/logoutRepository";
import { injectable } from "tsyringe";

import { revokeAllSessionsForUser, revokeSessionRow } from "../../services/userSessionService";

@injectable()
export class LogoutUseCase {
  /**
   * Revoga o token de sessão (purpose: 'session') e a `UserSession` ligada ao
   * `sid` do token atual. O dispositivo lembrado é preservado — "contas salvas"
   * continuam funcionando depois do logout normal.
   */
  async execute(userId: string, refreshToken?: string, sid?: string): Promise<number> {
    let count = 0;

    if (refreshToken) {
      const result = await logoutRepository.deleteAllRefreshTokenForResult(userId, refreshToken);
      count = result.count;
    }

    if (sid) {
      let row: {
        id: string;
        userId: string;
        revokedAt: Date | null;
        refreshTokenId: string | null;
        rememberedTokenId: string | null;
      } | null = null;
      try {
        row = await logoutRepository.findUserSession(sid);
      } catch {
        row = null;
      }
      if (row && row.userId === userId && !row.revokedAt) {
        await revokeSessionRow(row, { reason: "logout", keepRemembered: true });
      }
    }

    return count;
  }

  /** Esquecer a conta neste navegador preserva os demais dispositivos. */
  async revokeRememberedDevice(userId: string, token: string): Promise<number> {
    const result = await logoutRepository.deleteRememberedDeviceToken(userId, token);
    return result.count;
  }

  /** Revoga TODOS os tokens + todas as `UserSession` ativas do usuário. */
  async revokeAllSessions(userId: string): Promise<{ tokens: number; sessions: number }> {
    const result = await revokeAllSessionsForUser(userId, { reason: "revoke-all-sessions" });
    return { tokens: result.tokens, sessions: result.sessions };
  }
}
