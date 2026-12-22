import { FastifyRequest, FastifyReply } from "fastify";
import { validateSchema } from "@/shared/utils/zodValidation";
import { refreshSchema } from "../../schemas/authSchemas";
import { logAccess } from "@/shared/services/accessLogService";
import { verify, sign, Secret, SignOptions, JsonWebTokenError } from "jsonwebtoken";
import { randomUUID } from "node:crypto";
import auth from "@/config/auth";

import { container } from "tsyringe";
import type { IUserRepository } from "@/modules/users/repositories/IUserRepository";
import { mapRole, parseDuration } from "@/shared/utils/authUtils";
import { getAuthCookieSecurityOptions } from "../../utils/authCookieOptions";
import { getModuleLogger } from "@/shared/utils/logger";
import { findUsableRefreshToken, rotateSessionToken } from "../../services/refreshTokenUtils";
import { resolveActiveSession } from "../../services/activeShopSession";
import { recordUserActivity } from "@/modules/traffic/infra/userActivity";

const log = getModuleLogger("auth-refresh");

export const validateRefresh = validateSchema(refreshSchema);

type RefreshJwt = {
  sub: string;
  persistent?: boolean;
  purpose?: string;
  activeBarbershopId?: string;
  /** Id da `UserSession` (tokens antigos podem não ter). */
  sid?: string;
};

export class RefreshController {
  async handle(request: FastifyRequest, reply: FastifyReply) {
    const refreshToken = request.cookies.refresh_token;
    if (!refreshToken) {
      return reply.status(401).send({ message: "Refresh token não fornecido" });
    }
    try {
      const decoded = verify(refreshToken, auth.refreshSecret as Secret) as RefreshJwt;
      const invalidToken = () => reply.status(401).send({ message: "Refresh token inválido" });
      if (!decoded.sub || (decoded.purpose !== undefined && decoded.purpose !== "session")) {
        return invalidToken();
      }

      const readSessionToken = () =>
        findUsableRefreshToken(refreshToken, decoded.sub, "session", decoded.sid);
      const { record: tokenRecord, concurrentReuse } = await readSessionToken();
      if (!tokenRecord) return invalidToken();

      const userRepo = container.resolve<IUserRepository>("UserRepository");
      const user = await userRepo.findById(decoded.sub);
      if (!user?.active || user.deletedAt) {
        return reply.status(401).send({ message: "Usuário inválido" });
      }

      let rememberMe = decoded.persistent === true;
      let session = await resolveActiveSession(user, decoded.activeBarbershopId);
      let cookieToken = tokenRecord.token;
      let useCurrent = concurrentReuse;
      if (!concurrentReuse) {
        const refreshOpts: SignOptions = {
          expiresIn: auth.refreshExpiresIn as SignOptions["expiresIn"],
        };
        const keepActiveShop = Boolean(
          session.barbershopId && session.barbershopId !== user.barbershopId
        );
        const newRefreshToken = sign(
          {
            sub: user.id,
            jti: randomUUID(),
            persistent: rememberMe,
            purpose: "session",
            ...(decoded.sid ? { sid: decoded.sid } : {}),
            ...(keepActiveShop ? { activeBarbershopId: session.barbershopId } : {}),
          },
          auth.refreshSecret as Secret,
          refreshOpts
        );
        const expiresAt = new Date(Date.now() + parseDuration(auth.refreshExpiresIn));
        if (await rotateSessionToken(tokenRecord, newRefreshToken, expiresAt, decoded.sid)) {
          cookieToken = newRefreshToken;
        } else {
          // Outra aba concluiu a rotação entre a leitura e a escrita, ou houve logout.
          const winner = await readSessionToken();
          if (!winner.record || !winner.concurrentReuse) return invalidToken();
          cookieToken = winner.record.token;
          useCurrent = true;
        }
      }

      if (useCurrent) {
        const current = verify(cookieToken, auth.refreshSecret as Secret) as RefreshJwt;
        if (
          current.sub !== decoded.sub ||
          current.sid !== decoded.sid ||
          current.purpose !== "session"
        ) {
          return invalidToken();
        }
        rememberMe = current.persistent === true;
        // Uma troca de unidade pode ter vencido a corrida com a renovação da aba.
        if (current.activeBarbershopId !== decoded.activeBarbershopId) {
          session = await resolveActiveSession(user, current.activeBarbershopId);
        }
        log.info({ userId: decoded.sub }, "refresh reuse within grace window");
      }

      const accessOpts: SignOptions = {
        subject: user.id,
        expiresIn: auth.expiresIn as SignOptions["expiresIn"],
      };
      const accessToken = sign(
        {
          role: session.role,
          barbershopId: session.barbershopId ?? undefined,
          ...(decoded.sid ? { sid: decoded.sid } : {}),
        },
        auth.secret as Secret,
        accessOpts
      );

      logAccess({
        userId: user.id,
        email: user.email,
        action: "REFRESH",
        ipAddress: request.ip,
        userAgent: request.headers["user-agent"],
        success: true,
      });

      // Sessão ativa conta como "usuário logado distinto" do dia — o SET NX
      // no Redis garante no máximo um upsert por usuário/dia.
      await recordUserActivity(user.id);

      reply.setCookie("refresh_token", cookieToken, {
        ...getAuthCookieSecurityOptions(),
        ...(rememberMe ? { maxAge: parseDuration(auth.refreshExpiresIn) / 1000 } : {}),
      });

      return reply.status(200).send({
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
          role: mapRole(session.role),
          barbershopId: session.barbershopId ?? undefined,
          emailVerified: user.emailVerified ?? false,
        },
        accessToken,
      });
    } catch (error) {
      if (error instanceof JsonWebTokenError) {
        return reply.status(401).send({ message: "Refresh token inválido" });
      }
      throw error;
    }
  }
}
