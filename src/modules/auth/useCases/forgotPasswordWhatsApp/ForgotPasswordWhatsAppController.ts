import { FastifyReply, FastifyRequest } from "fastify";
import { container } from "tsyringe";
import { z } from "zod";
import { validateSchema } from "@/shared/utils/zodValidation";
import { ForgotPasswordWhatsAppUseCase } from "./ForgotPasswordWhatsAppUseCase";

const email = z.string().email("E-mail inválido");

const recaptchaToken = z.string().optional().default("");

export const validateRecoveryNumbers = validateSchema(z.object({ email, recaptchaToken }).strict());
export const validateForgotPasswordWhatsApp = validateSchema(
  z.object({ email, recaptchaToken, numberId: z.string().uuid("Número inválido").optional() }).strict()
);
export const validateConfirmWhatsAppCode = validateSchema(
  z.object({ email, code: z.string().regex(/^\d{6}$/, "Código inválido") }).strict()
);

export class ForgotPasswordWhatsAppController {
  async numbers(request: FastifyRequest, reply: FastifyReply) {
    const { email } = request.body as { email: string };
    const result = await container.resolve(ForgotPasswordWhatsAppUseCase).numbers(email);
    return reply.status(200).send({ success: true, ...result });
  }

  async request(request: FastifyRequest, reply: FastifyReply) {
    const { email, numberId } = request.body as { email: string; numberId?: string };
    const useCase = container.resolve(ForgotPasswordWhatsAppUseCase);
    const result = await useCase.request(email, request.ip, numberId);
    return reply.status(200).send({ success: true, ...result });
  }

  async confirm(request: FastifyRequest, reply: FastifyReply) {
    const { email, code } = request.body as { email: string; code: string };
    const result = await container.resolve(ForgotPasswordWhatsAppUseCase).confirm(email, code);
    return reply.status(200).send({ success: true, ...result });
  }
}
