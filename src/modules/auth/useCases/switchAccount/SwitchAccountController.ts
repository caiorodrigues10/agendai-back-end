import type { FastifyRequest, FastifyReply } from "fastify";
import { verify, JsonWebTokenError } from "jsonwebtoken";
import auth from "@/config/auth";
import { checkBarbershopAccess } from "@/modules/subscriptions/utils/checkBarbershopAccess";
import { logAccess } from "@/shared/services/accessLogService";
import { validateSchema } from "@/shared/utils/zodValidation";
import { switchAccountControllerRepository } from "../../infra/persistence/switchAccountControllerRepository";
import { switchAccountSchema } from "../../schemas/authSchemas";
import { issueAuthSession } from "../../services/issueAuthSession";
import { findUsableRefreshToken } from "../../services/refreshTokenUtils";
import { getAuthCookieSecurityOptions } from "../../utils/authCookieOptions";

export const validateSwitchAccount = validateSchema(switchAccountSchema);

export class SwitchAccountController {
  async handle(request: FastifyRequest, reply: FastifyReply) {
    const { userId } = request.body as { userId: string };
    const cookieName = `saved_refresh_${userId}`;
    const savedToken = request.cookies[cookieName];
    reply.header("Cache-Control", "private, no-store");

    const requireLogin = () => {
      if (savedToken) {
        reply.setCookie(cookieName, "", { ...getAuthCookieSecurityOptions(), maxAge: 0 });
      }
      return reply.status(401).send({
        code: "SAVED_LOGIN_REQUIRED",
        message: "Entre novamente para confirmar seu acesso neste dispositivo.",
      });
    };

    if (!savedToken) return requireLogin();
    try {
      const claims = verify(savedToken, auth.refreshSecret);
      if (
        typeof claims === "string" ||
        claims.sub !== userId ||
        claims.purpose !== "remembered_device"
      ) {
        return requireLogin();
      }
    } catch (error) {
      if (error instanceof JsonWebTokenError) return requireLogin();
      throw error;
    }

    const { record } = await findUsableRefreshToken(savedToken, userId, "remembered_device");
    if (!record || record.token !== savedToken) return requireLogin();

    const user = await switchAccountControllerRepository.findUser(userId);
    if (!user?.active || user.deletedAt) return requireLogin();
    if (user.barbershopId) {
      await checkBarbershopAccess(user.barbershopId, user.cpf ?? undefined);
    }

    const session = await issueAuthSession(user, reply, true, {
      ip: request.ip,
      userAgent: request.headers["user-agent"],
      rememberedTokenId: record.id,
    });
    logAccess({
      userId,
      email: user.email,
      action: "SWITCH_ACCOUNT",
      ipAddress: request.ip,
      userAgent: request.headers["user-agent"],
      success: true,
    });
    return reply.status(200).send(session);
  }
}
