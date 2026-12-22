import type { RefreshToken, RefreshTokenPurpose } from "@prisma/client";
import { getModuleLogger } from "@/shared/utils/logger";
import { refreshControllerRepository as repository } from "../infra/persistence/refreshControllerRepository";

const log = getModuleLogger("auth-refresh");

/** Duas abas / PWA+browser disparam refresh juntos; o 2º chega com o cookie já rotacionado. */
export const REFRESH_REUSE_GRACE_MS = 15_000;

type RefreshTokenResult = {
  record: RefreshToken | null;
  concurrentReuse: boolean;
};

/**
 * Só uma sessão rastreável pode recuperar a própria rotação recente.
 * Dispositivo lembrado e sessão legada sem sid sempre exigem o valor exato.
 */
export async function findUsableRefreshToken(
  refreshToken: string,
  userId: string,
  purpose: RefreshTokenPurpose,
  sid?: string
): Promise<RefreshTokenResult> {
  const denied = { record: null, concurrentReuse: false };
  let tokenId: string | undefined;
  if (purpose === "session" && sid) {
    const session = await repository.findSession(sid);
    if (
      !session?.refreshTokenId ||
      session.userId !== userId ||
      session.revokedAt ||
      session.expiresAt.getTime() <= Date.now()
    ) {
      return denied;
    }
    tokenId = session.refreshTokenId;
  }

  const record = await repository.findToken(
    userId,
    purpose,
    tokenId ? { id: tokenId } : { token: refreshToken }
  );
  if (!record || record.expiresAt.getTime() <= Date.now()) return denied;
  if (record.token === refreshToken) return { record, concurrentReuse: false };
  if (!tokenId || record.createdAt.getTime() < Date.now() - REFRESH_REUSE_GRACE_MS) return denied;
  return { record, concurrentReuse: true };
}

export async function rotateSessionToken(
  record: RefreshToken,
  nextToken: string,
  expiresAt: Date,
  sid?: string
): Promise<boolean> {
  const result = await repository.rotate(record, nextToken, expiresAt);
  if (result.count !== 1) return false;
  if (sid) {
    const extended = await repository
      .extendSession(sid, record, expiresAt)
      .catch((err: unknown) => log.error({ err, sid }, "falha ao atualizar sessão no refresh"));
    // O logout pode ter revogado a sessão entre a troca do token e a extensão.
    if (extended && extended.count === 0) return false;
  }
  return true;
}
