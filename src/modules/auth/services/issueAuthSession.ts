import { sign, Secret, SignOptions } from "jsonwebtoken";
import { randomUUID } from "node:crypto";
import { FastifyReply } from "fastify";
import auth from "@/config/auth";
import { prisma } from "@/libs/prismaClient";
import { parseDuration } from "@/shared/utils/authUtils";
import { getAuthCookieSecurityOptions } from "../utils/authCookieOptions";
import { createUserSession, newSessionId, type SessionContext } from "./userSessionService";

interface UserLike {
  id: string;
  name: string;
  email: string;
  role: string;
  barbershopId: string | null;
  cpf: string | null;
  emailVerified?: boolean;
  avatarUrl?: string | null;
  /** Permissões de funcionário (EMPLOYEE). OWNER/MASTER_ADMIN: indefinido (acesso total). */
  permissions?: string[] | null;
}

function mapRole(role: string): "admin" | "owner" | "employee" {
  if (role === "MASTER_ADMIN") return "admin";
  if (role === "OWNER") return "owner";
  return "employee";
}

/**
 * Emite uma sessão de autenticação com DOIS refresh tokens independentes:
 *
 * 1. **Token de sessão** (`purpose: 'session'`) — cookie `refresh_token`.
 *    - Rotacionado a cada /refresh.
 *    - Revogado no /logout (Sair normal).
 *    - Se rememberMe=false, NÃO tem maxAge (session cookie — morre ao fechar o browser).
 *
 * 2. **Token de dispositivo lembrado** (`purpose: 'remembered_device'`) — cookie `saved_refresh_{userId}`.
 *    - SEMPRE tem maxAge (sobrevive ao fechar o browser).
 *    - Criado no login inicial e reutilizado ao escolher um acesso salvo.
 *    - NÃO é rotacionado no /refresh.
 *    - NÃO é revogado no /logout (Sair normal).
 *    - Revogado apenas no /forget-account, /revoke-all-sessions ou quando
 *      a sessão do login é encerrada (admin/usuário "encerrar dispositivo").
 *
 * Todo login cria uma linha em `UserSession` (claim `sid` em access + refresh),
 * que é o que permite listar/encerrar dispositivos depois.
 */
export async function issueAuthSession(
  user: UserLike,
  reply?: FastifyReply,
  rememberMe = true,
  context?: SessionContext & { rememberedTokenId?: string }
) {
  const sid = newSessionId();

  const accessOpts: SignOptions = {
    subject: user.id,
    expiresIn: auth.expiresIn as SignOptions["expiresIn"],
  };
  const accessToken = sign(
    { role: user.role, barbershopId: user.barbershopId ?? undefined, sid },
    auth.secret as Secret,
    accessOpts
  );

  const refreshExpiresMs = parseDuration(auth.refreshExpiresIn);
  const expiresAt = new Date(Date.now() + refreshExpiresMs);
  const refreshOpts: SignOptions = { expiresIn: auth.refreshExpiresIn as SignOptions["expiresIn"] };

  // --- Token de sessão (purpose: 'session') ---
  const sessionToken = sign(
    { sub: user.id, jti: randomUUID(), persistent: rememberMe, purpose: "session" as const, sid },
    auth.refreshSecret as Secret,
    refreshOpts
  );

  // Limpar tokens expirados deste usuário
  await prisma.refreshToken.deleteMany({
    where: { userId: user.id, expiresAt: { lt: new Date() } },
  });

  // Criar registro de sessão
  const sessionTokenRow = await prisma.refreshToken.create({
    data: { token: sessionToken, userId: user.id, purpose: "session", expiresAt },
  });

  // O acesso rápido reutiliza o dispositivo já validado, sem renovar a validade dele.
  let rememberedTokenId = context?.rememberedTokenId;
  let rememberedDeviceToken: string | undefined;
  if (!rememberedTokenId) {
    rememberedDeviceToken = sign(
      { sub: user.id, jti: randomUUID(), persistent: true, purpose: "remembered_device" },
      auth.refreshSecret as Secret,
      refreshOpts
    );
    const rememberedTokenRow = await prisma.refreshToken.create({
      data: {
        token: rememberedDeviceToken,
        userId: user.id,
        purpose: "remembered_device",
        expiresAt,
      },
    });
    rememberedTokenId = rememberedTokenRow.id;
  }

  await createUserSession({
    id: sid,
    userId: user.id,
    barbershopId: user.barbershopId,
    refreshTokenId: sessionTokenRow.id,
    rememberedTokenId,
    expiresAt,
    ip: context?.ip,
    userAgent: context?.userAgent,
  });

  if (reply) {
    // Cookie de sessão — SEM maxAge quando rememberMe=false (session cookie)
    reply.setCookie("refresh_token", sessionToken, {
      ...getAuthCookieSecurityOptions(),
      ...(rememberMe ? { maxAge: refreshExpiresMs / 1000 } : {}),
    });

    if (rememberedDeviceToken) {
      reply.setCookie(`saved_refresh_${user.id}`, rememberedDeviceToken, {
        ...getAuthCookieSecurityOptions(),
        maxAge: refreshExpiresMs / 1000,
      });
    }
  }

  const session = {
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      role: mapRole(user.role),
      barbershopId: user.barbershopId ?? undefined,
      emailVerified: user.emailVerified ?? false,
      avatarUrl: user.avatarUrl ?? undefined,
      // Mesma convenção de GET /auth/me: EMPLOYEE carrega permissões;
      // papéis privilegiados vêm implícitos no papel.
      permissions: mapRole(user.role) === "employee" ? (user.permissions ?? []) : undefined,
      internalPermissions: user.role === "MASTER_ADMIN" ? (user.permissions ?? []) : undefined,
    },
    accessToken,
  };

  return reply ? session : { ...session, refreshToken: sessionToken };
}
