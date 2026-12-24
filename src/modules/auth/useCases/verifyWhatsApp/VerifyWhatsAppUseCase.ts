import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import { prisma } from "@/libs/prismaClient";
import { allowedPhones, maskPhone } from "@/modules/auth/services/userPhones";
import { rlsTransaction } from "@/libs/prismaExtensions";
import { AppError } from "@/shared/errors/AppError";
import { getApiRedisConnection } from "@/shared/infra/queue/redisConnection";
import { sendWhatsAppMessageDetailed } from "@/shared/services/evolutionApiService";

const CODE_TTL_SECONDS = 10 * 60;
const COOLDOWN_SECONDS = 60;
const MAX_ATTEMPTS = 5;
const MAX_SENDS_PER_DAY = 5;

const key = (kind: string, id: string) => `verify-wa:${kind}:${id}`;
const hash = (userId: string, code: string) => createHash("sha256").update(`${userId}:${code}`).digest("hex");

/** Identifica o número escolhido sem mandar o telefone ao navegador. */
const numberId = (userId: string, phone: string) => hash(userId, phone).slice(0, 32);

export class VerifyWhatsAppUseCase {
  /** Os telefones vêm sempre do cadastro, nunca do corpo da requisição. */
  private async findPhones(userId: string) {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, name: true, role: true, phone: true, emailVerified: true, barbershopId: true },
    });
    if (!user) throw new AppError("Usuário não encontrado", 404);
    if (user.emailVerified) throw new AppError("Sua conta já está verificada", 400);
    const phones = await allowedPhones(user);
    if (!phones.length) throw new AppError("Sua conta não tem um WhatsApp disponível. Use a verificação por e-mail.", 400);
    return { user, phones };
  }

  async numbers(userId: string) {
    const { phones } = await this.findPhones(userId);
    return {
      numbers: phones.map(({ phone, kind }) => ({ id: numberId(userId, phone), masked: maskPhone(phone), kind })),
    };
  }

  async send(userId: string, chosenId?: string) {
    const { user, phones } = await this.findPhones(userId);
    // Sem escolha (tela antiga), vale o primeiro: conta, depois principal.
    const phone = chosenId ? phones.find((p) => numberId(userId, p.phone) === chosenId)?.phone : phones[0].phone;
    if (!phone) throw new AppError("Esse número não está mais disponível. Escolha outro.", 400);
    const redis = getApiRedisConnection();

    const free = await redis.set(key("cooldown", userId), "1", "EX", COOLDOWN_SECONDS, "NX");
    if (!free) throw new AppError("Aguarde um minuto para pedir um novo código.", 429);

    // limite por número: impede usar o bot para incomodar terceiros com várias contas
    const sends = await redis.incr(key("daily", phone));
    if (sends === 1) await redis.expire(key("daily", phone), 86_400);
    if (sends > MAX_SENDS_PER_DAY) throw new AppError("Limite de códigos de hoje atingido. Use a verificação por e-mail.", 429);

    const code = String(randomInt(100_000, 1_000_000));
    await redis.set(key("code", userId), hash(userId, code), "EX", CODE_TTL_SECONDS);
    await redis.del(key("attempts", userId));

    const firstName = user.name.trim().split(/\s+/)[0];
    const message = [
      `Oi, ${firstName}! 👋 Aqui é o assistente do *Agenda Já*.`,
      "",
      `Seu código de verificação é: *${code}*`,
      "",
      "Ele vale por 10 minutos. Digite na tela de verificação e pronto! ✂️",
      "Não compartilhe com ninguém. Se não foi você que pediu, é só ignorar esta mensagem.",
    ].join("\n");

    const result = await sendWhatsAppMessageDetailed(phone, message, { platform: true });
    if (!result.ok) {
      await redis.del(key("code", userId), key("cooldown", userId));
      throw new AppError("Não conseguimos enviar pelo WhatsApp agora. Tente de novo ou use o e-mail.", 503);
    }
    return { phoneHint: `final ${phone.slice(-4)}`, expiresInSeconds: CODE_TTL_SECONDS, resendInSeconds: COOLDOWN_SECONDS };
  }

  async confirm(userId: string, code: string) {
    const redis = getApiRedisConnection();
    const stored = await redis.get(key("code", userId));
    if (!stored) throw new AppError("Código expirado. Peça um novo.", 400);

    const attempts = await redis.incr(key("attempts", userId));
    if (attempts === 1) await redis.expire(key("attempts", userId), CODE_TTL_SECONDS);
    if (attempts > MAX_ATTEMPTS) {
      await redis.del(key("code", userId));
      throw new AppError("Muitas tentativas. Peça um novo código.", 429);
    }
    if (!timingSafeEqual(Buffer.from(stored), Buffer.from(hash(userId, code)))) {
      throw new AppError("Código incorreto. Confira a mensagem e tente de novo.", 400);
    }

    await rlsTransaction(async (tx) => {
      await tx.user.update({ where: { id: userId }, data: { emailVerified: true } });
    });
    await redis.del(key("code", userId), key("attempts", userId));
  }
}
