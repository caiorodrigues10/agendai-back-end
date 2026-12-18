import { runTransaction } from "@/shared/infra/persistence/transactions";
import { registerRepository } from "@/modules/auth/infra/persistence/registerRepository";
import { inject, injectable } from "tsyringe";
import { sign, Secret, SignOptions } from "jsonwebtoken";
import { randomBytes, randomUUID } from "crypto";
import { FastifyReply } from "fastify";

import auth from "@/config/auth";
import { IHashProvider } from "@/shared/container/providers/HashProvider/IHashProvider";
import { AppError } from "@/shared/errors/AppError";
import { assertCpfNotBlocked } from "@/shared/services/blockedEntityService";
import { normalizeCpf, isValidCpf } from "@/shared/utils/cpfUtils";
import { ICpfNameVerifier } from "@/shared/services/cpfNameVerification/ICpfNameVerifier";
import { cpfNameVerificationMode } from "@/shared/services/cpfNameVerification/cpfNameVerification";
import { maskCpfForLogs, maskNameForLogs } from "@/shared/utils/logPrivacy";
import { mapUniqueConstraintError } from "@/shared/utils/prismaErrors";
import { checkCnpjAccess } from "@/modules/subscriptions/utils/checkBarbershopAccess";
import { SUBSCRIPTION_MESSAGES } from "@/shared/constants/subscriptionMessages";
import { enqueueEmail } from "@/shared/infra/queue";
import {
  attachReferralOnRegister,
  ensureReferralCode,
} from "@/modules/referrals/services/referralService";
import { validateEmail } from "@/shared/services/emailValidationService";
import { mapRole, parseDuration } from "@/shared/utils/authUtils";
import { getModuleLogger } from "@/shared/utils/logger";
import { seedBarbershopDefaults } from "@/shared/utils/seedBarbershopDefaults";
import {
  getSegmentConfig,
  resolveAudienceForSegment,
  normalizeSegmentOther,
} from "@/shared/segments";
import { isAdvertisingRestricted } from "@/shared/segments/advertising";
import type { BusinessSegment, TargetAudience } from "@prisma/client";
import { geocodeCity } from "@/shared/services/geocodeCity";
import { getAuthCookieSecurityOptions } from "../../utils/authCookieOptions";
import {
  createUserSession,
  newSessionId,
  type SessionContext,
} from "../../services/userSessionService";

const logger = getModuleLogger("register");

export interface IRegisterDTO {
  ownerName: string;
  email: string;
  password: string;
  cpf: string;
  barbershopName: string;
  whatsapp: string;
  businessSegment?: BusinessSegment;
  targetAudience?: TargetAudience | null;
  businessSegmentOther?: string;
  address?: string;
  city?: string;
  latitude?: number;
  longitude?: number;
  cnpj?: string;
  referralCode?: string;
  termsVersion: string;
  termsAccepted: boolean;
  marketingOptIn: boolean;
  lgpdConsent: boolean;
  schedule?: Array<{ dayOfWeek: number; isOpen: boolean; openTime: string; closeTime: string }>;
}

@injectable()
export class RegisterUseCase {
  constructor(
    @inject("HashProvider")
    private hashProvider: IHashProvider,
    @inject("CpfNameVerifier")
    private cpfNameVerifier: ICpfNameVerifier
  ) {}

  async execute(data: IRegisterDTO, reply?: FastifyReply, context?: SessionContext) {
    const email = data.email.trim().toLowerCase();
    const emailValidation = await validateEmail(email);
    if (!emailValidation.valid) {
      throw new AppError("E-mail inválido", 400);
    }

    const normalizedCpf = normalizeCpf(data.cpf);
    if (!isValidCpf(normalizedCpf)) {
      throw new AppError("CPF inválido", 400);
    }

    const existingEmail = await registerRepository.findUserForExistingEmail(email);
    if (existingEmail) {
      throw new AppError("E-mail já cadastrado", 400);
    }

    const existingCpf = await registerRepository.findUserForExistingCpf(normalizedCpf);
    if (existingCpf) {
      throw new AppError("CPF já cadastrado", 409);
    }

    await assertCpfNotBlocked(normalizedCpf);

    // Verificação de correspondência CPF × nome (feature flag CPF_NAME_VERIFICATION).
    // Modo off: não chama. warn: loga aviso em mismatch, não bloqueia.
    // enforce: bloqueia o cadastro em mismatch. CPF e nome são logados mascarados.
    if (cpfNameVerificationMode() !== "off") {
      const verification = await this.cpfNameVerifier.verify({
        cpf: normalizedCpf,
        name: data.ownerName,
      });
      if (verification.status === "mismatch") {
        if (cpfNameVerificationMode() === "enforce") {
          throw new AppError("CPF e nome do titular não conferem", 400);
        }
        logger.warn(
          {
            cpf: maskCpfForLogs(normalizedCpf),
            name: maskNameForLogs(data.ownerName),
          },
          "CPF e nome do titular não conferem (modo warn: cadastro não bloqueado)"
        );
      }
    }

    const normalizedCnpj = data.cnpj?.replace(/\D/g, "") || undefined;
    if (normalizedCnpj) {
      const existingShop = await registerRepository.findBarbershopForExistingShop(normalizedCnpj);
      if (existingShop) {
        throw new AppError(SUBSCRIPTION_MESSAGES.CNPJ_DUPLICATE, 400);
      }
      await checkCnpjAccess(normalizedCnpj);
    }

    const hashedPassword = await this.hashProvider.hash(data.password);
    const verificationToken = randomBytes(32).toString("hex");
    const tokenExpires = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const now = new Date();

    let city = data.city?.trim() || undefined;
    let latitude = data.latitude;
    let longitude = data.longitude;
    if (city && latitude === undefined && longitude === undefined) {
      try {
        const location = await geocodeCity(city);
        city = location.city;
        latitude = location.latitude;
        longitude = location.longitude;
      } catch {
        // Cadastro não deve falhar se o geocoding estiver indisponível.
      }
    }

    // Segmento do cadastro: define catálogo, horário, modo e o que o
    // estabelecimento pode divulgar (advertisingRestricted).
    const segment = data.businessSegment ?? "BARBERSHOP";

    let user;
    try {
      user = await runTransaction(async (tx) => {
        // Público normalizado no backend: PETSHOP zera, o resto cai no
        // sugerido do segmento quando o usuário não escolheu.
        const targetAudience = resolveAudienceForSegment(segment, data.targetAudience);
        const segmentOther = normalizeSegmentOther(data.businessSegment, data.businessSegmentOther);

        const barbershop = await tx.barbershop.create({
          data: {
            name: data.barbershopName,
            whatsapp: data.whatsapp.replace(/\D/g, ""),
            approvalStatus: "APPROVED",
            businessSegment: segment,
            ...(targetAudience ? { targetAudience } : {}),
            ...(segmentOther ? { businessSegmentOther: segmentOther } : {}),
            // Só aplicado quando o segmento veio informado: quem cadastrou sem
            // segmento continua recebendo HYBRID, o default do banco.
            ...(data.businessSegment
              ? { operationMode: getSegmentConfig(segment).suggestedOperationMode }
              : {}),
            ...(normalizedCnpj ? { cnpj: normalizedCnpj } : {}),
            ...(data.address ? { address: data.address.trim() } : {}),
            ...(city ? { city } : {}),
            ...(latitude !== undefined ? { latitude } : {}),
            ...(longitude !== undefined ? { longitude } : {}),
          },
        });

        // Catálogo e horário sugeridos do segmento escolhido
        await seedBarbershopDefaults(tx, barbershop.id, segment, data.schedule);

        const created = await tx.user.create({
          data: {
            name: data.ownerName,
            email,
            password: hashedPassword,
            role: "OWNER",
            barbershopId: barbershop.id,
            cpf: normalizedCpf,
            emailVerified: false,
            termsVersion: data.termsVersion,
            termsAcceptedAt: data.termsAccepted ? now : null,
            marketingOptIn: data.marketingOptIn,
            marketingOptInAt: data.marketingOptIn ? now : null,
            lgpdConsentAt: data.lgpdConsent ? now : null,
          },
          select: {
            id: true,
            name: true,
            email: true,
            role: true,
            barbershopId: true,
          },
        });

        await tx.verificationToken.create({
          data: {
            token: verificationToken,
            userId: created.id,
            expiresAt: tokenExpires,
          },
        });

        return created;
      });
    } catch (error) {
      throw mapUniqueConstraintError(error) ?? error;
    }

    const sid = newSessionId();

    const accessOpts: SignOptions = {
      subject: user.id,
      expiresIn: auth.expiresIn as SignOptions["expiresIn"],
    };
    const accessToken = sign(
      { role: user.role, barbershopId: user.barbershopId ?? undefined, sid },
      auth.secret as Secret,
      accessOpts
    );

    const expiresAt = new Date(Date.now() + parseDuration(auth.refreshExpiresIn));
    const refreshOpts: SignOptions = {
      expiresIn: auth.refreshExpiresIn as SignOptions["expiresIn"],
    };
    const refreshToken = sign(
      { sub: user.id, jti: randomUUID(), sid },
      auth.refreshSecret as Secret,
      refreshOpts
    );

    await registerRepository.deleteAllRefreshToken(user.id);

    const refreshTokenRow = await registerRepository.createRefreshToken({
      refreshToken,
      inputUserId: user.id,
      expiresAt,
    });

    await createUserSession({
      id: sid,
      userId: user.id,
      barbershopId: user.barbershopId,
      refreshTokenId: refreshTokenRow.id,
      expiresAt,
      ip: context?.ip,
      userAgent: context?.userAgent,
    });

    // Código de indicação do novo owner (para compartilhar depois).
    // Segmento com restrição de publicidade (ex.: advocacia) não gera
    // código de indicação: indicação é divulgação comercial.
    if (user.barbershopId && !isAdvertisingRestricted(segment)) {
      await ensureReferralCode({
        ownerUserId: user.id,
        barbershopId: user.barbershopId,
      }).catch((err) => {
        logger.error({ err }, "Falha ao gerar código de indicação");
      });

      await attachReferralOnRegister({
        referralCode: data.referralCode,
        refereeUserId: user.id,
        refereeBarbershopId: user.barbershopId,
        refereeOwnerName: user.name,
        refereeEmail: user.email,
        refereeCpf: normalizedCpf,
      }).catch((err) => {
        logger.error({ err }, "Falha ao anexar indicação");
      });
    }

    await enqueueEmail({
      kind: "verify_email",
      ownerName: user.name,
      email: user.email,
      token: verificationToken,
      deduplicationKey: `verify-email:${user.id}`,
    }).catch((err) => {
      logger.error({ err }, "Falha ao enfileirar verificação de e-mail");
    });

    // Boas-vindas (não bloqueia cadastro se fila/e-mail falhar)
    await enqueueEmail({
      kind: "welcome",
      ownerName: user.name,
      barbershopName: data.barbershopName,
      email: user.email,
      deduplicationKey: `welcome:${user.id}`,
    }).catch((err) => {
      logger.error({ err }, "Falha ao enfileirar e-mail de boas-vindas");
    });

    if (reply) {
      reply.setCookie("refresh_token", refreshToken, {
        ...getAuthCookieSecurityOptions(),
        maxAge: parseDuration(auth.refreshExpiresIn) / 1000,
      });
    }

    const session = {
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: mapRole(user.role),
        barbershopId: user.barbershopId ?? undefined,
      },
      accessToken,
    };

    return reply ? session : { ...session, refreshToken };
  }
}
