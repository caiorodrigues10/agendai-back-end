import { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";

import { recordUserActivity } from "@/modules/traffic/infra/userActivity";
import { logAccess } from "@/shared/services/accessLogService";
import { validateSchema } from "@/shared/utils/zodValidation";
import { PhoneLoginUseCase } from "./PhoneLoginUseCase";

const phone = z.string().regex(/^[1-9]{2}9\d{8}$/, "Informe um celular com DDD");

export const validatePhoneSendCode = validateSchema(
  z.object({ phone, recaptchaToken: z.string().optional().default("") }).strict()
);
export const validatePhoneVerify = validateSchema(
  z.object({ phone, code: z.string().regex(/^\d{6}$/, "Código inválido") }).strict()
);

export class PhoneLoginController {
  async sendCode(request: FastifyRequest, reply: FastifyReply) {
    const body = request.body as { phone: string };
    await new PhoneLoginUseCase().sendCode(body.phone);
    return reply.status(200).send({ success: true });
  }

  async verify(request: FastifyRequest, reply: FastifyReply) {
    const body = request.body as { phone: string; code: string };
    const userAgent = request.headers["user-agent"];
    const result = await new PhoneLoginUseCase().verify(body.phone, body.code, reply, {
      ip: request.ip,
      userAgent,
    });
    if (!result.registered) return reply.status(200).send({ registered: false });

    const session = result.session as { user?: { id?: string } };
    logAccess({ userId: session.user?.id, action: "LOGIN", ipAddress: request.ip, userAgent, success: true });
    await recordUserActivity(session.user?.id);
    return reply.status(200).send({ registered: true, ...result.session });
  }
}
