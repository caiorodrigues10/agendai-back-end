import { FastifyRequest, FastifyReply } from "fastify";
import { AppError } from "@/shared/errors/AppError";
import { VerifyWhatsAppUseCase } from "./VerifyWhatsAppUseCase";

export class VerifyWhatsAppController {
  async numbers(request: FastifyRequest, reply: FastifyReply) {
    const data = await new VerifyWhatsAppUseCase().numbers(request.user!.id);
    return reply.status(200).send({ success: true, ...data });
  }

  async send(request: FastifyRequest, reply: FastifyReply) {
    const chosen = (request.body as { numberId?: unknown } | undefined)?.numberId;
    const data = await new VerifyWhatsAppUseCase().send(request.user!.id, typeof chosen === "string" ? chosen : undefined);
    return reply.status(200).send({ success: true, ...data });
  }

  async confirm(request: FastifyRequest, reply: FastifyReply) {
    const code = String((request.body as { code?: unknown } | undefined)?.code ?? "").trim();
    if (!/^\d{6}$/.test(code)) throw new AppError("Digite os 6 números do código.", 400);
    await new VerifyWhatsAppUseCase().confirm(request.user!.id, code);
    return reply.status(200).send({ success: true });
  }
}
