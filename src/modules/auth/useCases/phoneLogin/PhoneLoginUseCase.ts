import { createHash, randomInt } from "node:crypto";
import { FastifyReply } from "fastify";

import { prisma } from "@/libs/prismaClient";
import { checkBarbershopAccess } from "@/modules/subscriptions/utils/checkBarbershopAccess";
import { AppError } from "@/shared/errors/AppError";
import { getApiRedisConnection } from "@/shared/infra/queue/redisConnection";
import { normalizeWhatsAppPhone, sendWhatsAppMessageDetailed } from "@/shared/services/evolutionApiService";
import { issueAuthSession } from "../../services/issueAuthSession";
import { allowedPhones } from "../../services/userPhones";
import type { SessionContext } from "../../services/userSessionService";

const CODE_TTL = 600;
const COOLDOWN = 60;
const MAX_TRIES = 5;
const MAX_SENDS_PER_DAY = 5;
/** Teto geral: protege o número da plataforma contra disparo em massa. */
const MAX_SENDS_PER_HOUR = 60;

const key = (kind: string, id: string) => `phone-login:${kind}:${id}`;
const hash = (phone: string, code: string) => createHash("sha256").update(`${phone}:${code}`).digest("hex");
const invalid = () => new AppError("Código inválido ou expirado", 400);

async function count(name: string, ttl: number) {
  const redis = getApiRedisConnection();
  const total = await redis.incr(name);
  if (total === 1) await redis.expire(name, ttl);
  return total;
}

/** Contas ativas que têm este número (telefone próprio ou, para o dono, do salão). */
async function findAccounts(phone: string) {
  const variants = [phone, phone.replace(/^55/, "")];
  const users = await prisma.user.findMany({
    where: {
      active: true,
      deletedAt: null,
      role: { not: "MASTER_ADMIN" },
      OR: [
        { phone: { in: variants } },
        { role: "OWNER", barbershop: { whatsapp: { in: variants } } },
        { role: "OWNER", barbershop: { extraWhatsappNumbers: { some: { normalizedPhone: { in: variants } } } } },
      ],
    },
    take: 5,
  });
  const found = [];
  for (const user of users) {
    // Número desconectado do bot não abre a conta.
    if ((await allowedPhones(user)).some((p) => p.phone === phone)) found.push(user);
  }
  return found;
}

export class PhoneLoginUseCase {
  async sendCode(rawPhone: string) {
    const phone = normalizeWhatsAppPhone(rawPhone);
    const redis = getApiRedisConnection();

    const free = await redis.set(key("cooldown", phone), "1", "EX", COOLDOWN, "NX");
    if (!free) throw new AppError("Aguarde um minuto para pedir outro código.", 429);
    if (
      (await count(key("day", phone), 86400)) > MAX_SENDS_PER_DAY ||
      (await count(key("hour", "all"), 3600)) > MAX_SENDS_PER_HOUR
    ) {
      throw new AppError("Muitas solicitações. Tente mais tarde ou entre com e-mail.", 429);
    }

    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    await redis.set(key("code", phone), hash(phone, code), "EX", CODE_TTL);
    await redis.del(key("tries", phone));

    const result = await sendWhatsAppMessageDetailed(
      phone,
      `Seu código de acesso ao Agenda Já é: ${code}\nEle vale por 10 minutos. Não compartilhe com ninguém.`,
      { platform: true }
    );
    if (!result.ok) {
      throw new AppError("Não foi possível enviar o código pelo WhatsApp. Tente novamente.", 502);
    }
  }

  async verify(rawPhone: string, code: string, reply: FastifyReply, context: SessionContext) {
    const phone = normalizeWhatsAppPhone(rawPhone);
    const redis = getApiRedisConnection();
    const codeKey = key("code", phone);

    const stored = await redis.get(codeKey);
    if (!stored) throw invalid();
    if ((await count(key("tries", phone), CODE_TTL)) > MAX_TRIES) {
      await redis.del(codeKey);
      throw new AppError("Muitas tentativas. Peça um novo código.", 429);
    }
    if (stored !== hash(phone, code)) throw invalid();
    // Uso único.
    if ((await redis.del(codeKey)) !== 1) throw invalid();

    const accounts = await findAccounts(phone);
    if (accounts.length === 0) return { registered: false as const };
    if (accounts.length > 1) {
      throw new AppError("Este número está em mais de uma conta. Entre com e-mail e senha.", 409);
    }

    const user = accounts[0];
    if (user.barbershopId) await checkBarbershopAccess(user.barbershopId, user.cpf ?? undefined);
    const session = await issueAuthSession(
      {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        barbershopId: user.barbershopId,
        cpf: user.cpf,
        emailVerified: user.emailVerified,
        permissions: user.permissions,
      },
      reply,
      true,
      context
    );
    return { registered: true as const, session };
  }
}
