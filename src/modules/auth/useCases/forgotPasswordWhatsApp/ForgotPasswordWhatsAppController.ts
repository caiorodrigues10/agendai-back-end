import { FastifyReply, FastifyRequest } from "fastify";
import { container } from "tsyringe";
import { z } from "zod";
import { validateSchema } from "@/shared/utils/zodValidation";
import { ForgotPasswordWhatsAppUseCase } from "./ForgotPasswordWhatsAppUseCase";

const email = z.string().email("E-mail inválido");

export const validateForgotPasswordWhatsApp = validateSchema(
  z.object({ email, recaptchaToken: z.string().optional().default("") }).strict()
);
export const validateConfirmWhatsAppCode = validateSchema(
  z.object({ email, code: z.string().regex(/^\d{6}$/, "Código inválido") }).strict()
);

export class ForgotPasswordWhatsAppController {
  async request(request: FastifyRequest, reply: FastifyReply) {
    const { email } = request.body as { email: string };
    const result = await container.resolve(ForgotPasswordWhatsAppUseCase).request(email, request.ip);
    return reply.status(200).send({ success: true, ...result });
  }

  async confirm(request: FastifyRequest, reply: FastifyReply) {
    const { email, code } = request.body as { email: string; code: string };
    const result = await container.resolve(ForgotPasswordWhatsAppUseCase).confirm(email, code);
    return reply.status(200).send({ success: true, ...result });
  }
}
