import { createHash, randomBytes, randomInt } from "node:crypto";
import { injectable } from "tsyringe";

import { prisma } from "@/libs/prismaClient";
import { forgotPasswordRepository } from "@/modules/auth/infra/persistence/forgotPasswordRepository";
import { getRedisConnection } from "@/shared/infra/queue/redisConnection";
import { AppError } from "@/shared/errors/AppError";
import { logAccess } from "@/shared/services/accessLogService";
import { sendWhatsAppMessageDetailed } from "@/shared/services/evolutionApiService";
import { getModuleLogger } from "@/shared/utils/logger";

const logger = getModuleLogger("forgot-password-whatsapp");
const CODE_TTL = 600;
const MAX_TRIES = 5;
const MAX_REQUESTS_PER_HOUR = 3;
const RESET_TOKEN_MINUTES = 15;
const GENERIC = {
  message: "Se houver uma conta com WhatsApp cadastrado, você receberá um código.",
};

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const invalid = () => new AppError("Código inválido ou expirado", 400);

@injectable()
export class ForgotPasswordWhatsAppUseCase {
  async request(rawEmail: string, ip: string) {
    const email = rawEmail.trim().toLowerCase();
    const redis = getRedisConnection();

    // Vale para qualquer e-mail, existente ou não (não revela contas).
    if ((await this.count(`forgotpwd:wa:rate:${email}`, 3600)) > MAX_REQUESTS_PER_HOUR) {
      throw new AppError("Muitas solicitações. Tente novamente em 1 hora.", 429);
    }

    const user = await forgotPasswordRepository.findUser(email);
    await logAccess({ email, action: "FORGOT_PASSWORD_REQUESTED", ipAddress: ip, success: true });

    // Administrador da plataforma recupera só por e-mail.
    if (!user || !user.active || user.deletedAt || user.role === "MASTER_ADMIN") return GENERIC;

    const phone = await this.findPhone(user);
    if (!phone) return GENERIC;

    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    await redis.set(`forgotpwd:wa:code:${email}`, hash(code), "EX", CODE_TTL);
    await redis.del(`forgotpwd:wa:tries:${email}`);

    const firstName = user.name.trim().split(/\s+/)[0];
    const text = [
      `Oi, ${firstName}! 👋 Aqui é o assistente do Agenda Já.`,
      `Seu código para criar uma nova senha é: ${code}`,
      "Ele vale por 10 minutos.",
      "Não compartilhe com ninguém. Se não foi você que pediu, é só ignorar esta mensagem.",
    ].join("\n");

    // Sem await: o tempo de resposta não pode revelar se a conta existe.
    void sendWhatsAppMessageDetailed(phone, text, { platform: true })
      .then((result) => {
        if (!result.ok) logger.warn({ errorCode: result.errorCode }, "Falha ao enviar código de senha");
      })
      .catch((err) => logger.error({ err }, "Falha ao enviar código de senha"));

    return GENERIC;
  }

  async confirm(rawEmail: string, code: string) {
    const email = rawEmail.trim().toLowerCase();
    const redis = getRedisConnection();
    const codeKey = `forgotpwd:wa:code:${email}`;

    const stored = await redis.get(codeKey);
    if (!stored) throw invalid();

    if ((await this.count(`forgotpwd:wa:tries:${email}`, CODE_TTL)) > MAX_TRIES) {
      await redis.del(codeKey);
      throw new AppError("Muitas tentativas. Peça um novo código.", 429);
    }
    if (stored !== hash(code)) throw invalid();
    // Uso único: só quem apagar a chave segue adiante.
    if ((await redis.del(codeKey)) !== 1) throw invalid();

    const user = await forgotPasswordRepository.findUser(email);
    if (!user || !user.active || user.deletedAt) throw invalid();

    await forgotPasswordRepository.updateAllPasswordResetToken(user.email);
    const resetToken = randomBytes(32).toString("hex");
    await forgotPasswordRepository.createPasswordResetTokenForResetRequest({
      userEmail: user.email,
      tokenHash: hash(resetToken),
      expiresAt: new Date(Date.now() + RESET_TOKEN_MINUTES * 60 * 1000),
    });
    return { resetToken };
  }

  private async findPhone(user: { phone: string | null; role: string; barbershopId: string | null }) {
    if (user.phone) return user.phone;
    // O número do salão só serve para o dono, nunca para um funcionário.
    if (user.role !== "OWNER" || !user.barbershopId) return null;
    const shop = await prisma.barbershop.findUnique({
      where: { id: user.barbershopId },
      select: { whatsapp: true },
    });
    return shop?.whatsapp || null;
  }

  private async count(key: string, ttl: number) {
    const redis = getRedisConnection();
    const total = await redis.incr(key);
    if (total === 1) await redis.expire(key, ttl);
    return total;
  }
}
