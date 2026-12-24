import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import { injectable } from "tsyringe";

import { prisma } from "@/libs/prismaClient";
import { forgotPasswordRepository } from "@/modules/auth/infra/persistence/forgotPasswordRepository";
import { getRedisConnection } from "@/shared/infra/queue/redisConnection";
import { AppError } from "@/shared/errors/AppError";
import { logAccess } from "@/shared/services/accessLogService";
import {
  normalizeWhatsAppPhone,
  sendWhatsAppMessageDetailed,
} from "@/shared/services/evolutionApiService";
import { getModuleLogger } from "@/shared/utils/logger";

const logger = getModuleLogger("forgot-password-whatsapp");
const CODE_TTL = 600;
const OPTIONS_TTL = 1800;
const MAX_TRIES = 5;
const MAX_REQUESTS_PER_HOUR = 3;
const MAX_LOOKUPS_PER_HOUR = 10;
const RESET_TOKEN_MINUTES = 15;
const GENERIC = {
  message: "Se houver uma conta com WhatsApp cadastrado, você receberá um código.",
};

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const invalid = () => new AppError("Código inválido ou expirado", 400);
const staleList = () => new AppError("A lista de números expirou. Busque os números novamente.", 400);

const optionsKey = (email: string) => `forgotpwd:wa:options:${email}`;

type PhoneKind = "account" | "main" | "extra";
type Option = { id: string; phone: string; kind: PhoneKind };
type RecoveryUser = { id: string; phone: string | null; role: string; barbershopId: string | null };

/** Só os 4 últimos dígitos saem do servidor. */
const mask = (phone: string) => `(••) •••••-${phone.slice(-4)}`;

@injectable()
export class ForgotPasswordWhatsAppUseCase {
  /** Números que podem receber o código. Conta inexistente devolve lista vazia. */
  async numbers(rawEmail: string) {
    const email = rawEmail.trim().toLowerCase();
    if ((await this.count(`forgotpwd:wa:lookup:${email}`, 3600)) > MAX_LOOKUPS_PER_HOUR) {
      throw new AppError("Muitas solicitações. Tente novamente em 1 hora.", 429);
    }

    const user = await this.findEligibleUser(email);
    if (!user) return { numbers: [] };

    // Os ids são sorteados e ficam no servidor: o navegador nunca vê o telefone.
    const options = await this.options(email, user);
    return {
      numbers: options.map(({ id, phone, kind }) => ({ id, masked: mask(phone), kind })),
    };
  }

  async request(rawEmail: string, ip: string, numberId?: string) {
    const email = rawEmail.trim().toLowerCase();
    const redis = getRedisConnection();

    // Vale para qualquer e-mail, existente ou não (não revela contas).
    if ((await this.count(`forgotpwd:wa:rate:${email}`, 3600)) > MAX_REQUESTS_PER_HOUR) {
      throw new AppError("Muitas solicitações. Tente novamente em 1 hora.", 429);
    }

    const user = await this.findEligibleUser(email);
    await logAccess({ email, action: "FORGOT_PASSWORD_REQUESTED", ipAddress: ip, success: true });

    if (!user) {
      if (numberId) throw staleList();
      return GENERIC;
    }

    let phone: string | undefined;
    if (numberId) {
      const chosen = (await this.storedOptions(email)).find((option) => option.id === numberId);
      // Confere de novo: o número pode ter sido removido depois da listagem.
      const stillAllowed = (await this.allowedPhones(user)).some((p) => p.phone === chosen?.phone);
      if (!chosen || !stillAllowed) throw staleList();
      phone = chosen.phone;
    } else {
      phone = (await this.allowedPhones(user))[0]?.phone;
    }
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

  private async findEligibleUser(email: string) {
    const user = await forgotPasswordRepository.findUser(email);
    // Administrador da plataforma recupera só por e-mail.
    if (!user || !user.active || user.deletedAt || user.role === "MASTER_ADMIN") return null;
    return user;
  }

  /**
   * Dono: o telefone da conta e os números do salão que usam o bot (principal e
   * extras). Demais usuários: só o próprio telefone, nunca os do salão.
   * Número desconectado do bot não recebe código.
   */
  private async allowedPhones(user: RecoveryUser) {
    const shop = user.barbershopId
      ? await prisma.barbershop.findUnique({
          where: { id: user.barbershopId },
          select: {
            whatsapp: true,
            extraWhatsappNumbers: {
              orderBy: { createdAt: "asc" },
              select: { normalizedPhone: true, disconnectedAt: true },
            },
          },
        })
      : null;

    const extras = shop?.extraWhatsappNumbers ?? [];
    const blocked = new Set(extras.filter((n) => n.disconnectedAt).map((n) => n.normalizedPhone));
    const candidates: { raw: string; kind: PhoneKind }[] = [{ raw: user.phone ?? "", kind: "account" }];
    if (user.role === "OWNER") {
      candidates.push({ raw: shop?.whatsapp ?? "", kind: "main" });
      for (const n of extras) candidates.push({ raw: n.normalizedPhone, kind: "extra" });
    }

    const found = new Map<string, PhoneKind>();
    for (const { raw, kind } of candidates) {
      const phone = normalizeWhatsAppPhone(raw);
      if (!phone || blocked.has(phone)) continue;
      // O mesmo número da conta e do salão aparece uma vez, com o papel no salão.
      if (!found.has(phone) || found.get(phone) === "account") found.set(phone, kind);
    }
    return [...found].map(([phone, kind]) => ({ phone, kind }));
  }

  /** Mantém o id de quem já foi listado, para buscar de novo não invalidar a tela aberta. */
  private async options(email: string, user: RecoveryUser): Promise<Option[]> {
    const previous = await this.storedOptions(email);
    const options = (await this.allowedPhones(user)).map((item) => ({
      ...item,
      id: previous.find((o) => o.phone === item.phone)?.id ?? randomUUID(),
    }));
    await getRedisConnection().set(optionsKey(email), JSON.stringify(options), "EX", OPTIONS_TTL);
    return options;
  }

  private async storedOptions(email: string): Promise<Option[]> {
    const raw = await getRedisConnection().get(optionsKey(email));
    return raw ? (JSON.parse(raw) as Option[]) : [];
  }

  private async count(key: string, ttl: number) {
    const redis = getRedisConnection();
    const total = await redis.incr(key);
    if (total === 1) await redis.expire(key, ttl);
    return total;
  }
}
