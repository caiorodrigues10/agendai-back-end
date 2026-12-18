import { runTransaction, type AppTx } from "@/shared/infra/persistence/transactions";
import { createShopWithOwnerRepository } from "@/modules/admin/infra/persistence/createShopWithOwnerRepository";
import { inject, injectable } from "tsyringe";
import { randomBytes } from "node:crypto";
import type { z } from "zod";

import { AppError } from "@/shared/errors/AppError";
import { IHashProvider } from "@/shared/container/providers/HashProvider/IHashProvider";
import { seedBarbershopDefaults } from "@/shared/utils/seedBarbershopDefaults";
import {
  getSegmentConfig,
  resolveAudienceForSegment,
  normalizeSegmentOther,
} from "@/shared/segments";
import { hashInviteToken } from "@/shared/utils/tokenHash";
import { checkCnpjAccess } from "@/modules/subscriptions/utils/checkBarbershopAccess";
import { enqueueEmail } from "@/shared/infra/queue/emailQueue";
import { getFrontendUrl } from "@/shared/constants/env";
import { TRIAL_DAYS } from "@/shared/constants/subscription";
import { getModuleLogger } from "@/shared/utils/logger";
import type { adminCreateBarbershopSchema } from "../../schemas/adminSchemas";

const logger = getModuleLogger("admin:create-shop-owner");
const INVITE_EXPIRES_HOURS = 72;

export type CreateShopWithOwnerInput = z.infer<typeof adminCreateBarbershopSchema>;

export interface CreateShopWithOwnerResult {
  barbershop: Record<string, unknown>;
  owner?: { id: string; email: string };
  subscription?: { planId: string; status: string; trialEnd: Date };
  inviteSent: boolean;
}

/**
 * Assistente "Novo salão" do master: cria salão + dono + assinatura de trial
 * em UMA transação. O e-mail de convite é enfileirado só depois do commit
 * (falha de e-mail não desfaz a criação — o master pode reenviar pelo detalhe
 * da conta). O token bruto nunca é persistido nem logado: só o hash SHA-256.
 */
@injectable()
export class CreateShopWithOwnerUseCase {
  constructor(
    @inject("HashProvider")
    private hashProvider: IHashProvider
  ) {}

  async execute(
    actor: { id: string; ip?: string },
    data: CreateShopWithOwnerInput
  ): Promise<CreateShopWithOwnerResult> {
    const {
      name,
      whatsapp,
      cnpj,
      address,
      active = true,
      owner,
      planId,
      trialDays,
      businessSegment,
      businessSegmentOther,
      targetAudience,
    } = data;

    const segment = businessSegment ?? "BARBERSHOP";
    const audience = resolveAudienceForSegment(segment, targetAudience);
    const segmentOther = normalizeSegmentOther(businessSegment, businessSegmentOther);

    if (cnpj) await checkCnpjAccess(cnpj);

    if (owner) {
      const emailTaken = await createShopWithOwnerRepository.findUserForEmailTaken(owner.email);
      if (emailTaken) {
        throw new AppError(
          "Já existe um usuário com este e-mail",
          409,
          undefined,
          "EMAIL_ALREADY_EXISTS"
        );
      }
    }

    let plan: { id: string } | null = null;
    if (planId) {
      plan = await createShopWithOwnerRepository.findPlan(planId);
      if (!plan) {
        throw new AppError("Plano não encontrado ou inativo", 400, undefined, "PLAN_NOT_AVAILABLE");
      }
    }

    // Hash do placeholder é calculado fora da transação (custoso).
    const ownerPasswordHash = owner
      ? await this.hashProvider.hash(randomBytes(32).toString("hex"))
      : null;
    const rawInviteToken = owner ? randomBytes(32).toString("hex") : null;
    const inviteExpiresAt = new Date(Date.now() + INVITE_EXPIRES_HOURS * 60 * 60 * 1000);
    const normalizedWhatsapp = whatsapp.replace(/\D/g, "") || whatsapp;

    const created = await runTransaction(
      async (tx: AppTx) => {
        const shop = await tx.barbershop.create({
          data: {
            name,
            whatsapp: normalizedWhatsapp,
            cnpj: cnpj ?? null,
            address: address ?? null,
            active,
            approvalStatus: "APPROVED",
            businessSegment: segment,
            ...(audience ? { targetAudience: audience } : {}),
            ...(segmentOther ? { businessSegmentOther: segmentOther } : {}),
            ...(businessSegment
              ? { operationMode: getSegmentConfig(segment).suggestedOperationMode }
              : {}),
          },
        });

        await seedBarbershopDefaults(tx, shop.id, segment);

        let ownerId: string | undefined;
        if (owner && ownerPasswordHash && rawInviteToken) {
          const ownerUser = await tx.user.create({
            data: {
              name: owner.name,
              email: owner.email,
              password: ownerPasswordHash,
              role: "OWNER",
              barbershopId: shop.id,
              active,
              emailVerified: false,
            },
          });
          ownerId = ownerUser.id;
          await tx.ownerInvite.create({
            data: {
              barbershopId: shop.id,
              email: owner.email,
              invitedById: actor.id,
              tokenHash: hashInviteToken(rawInviteToken),
              status: "PENDING",
              expiresAt: inviteExpiresAt,
            },
          });
        }

        let trialEnd: Date | undefined;
        if (plan) {
          trialEnd = new Date(Date.now() + (trialDays ?? TRIAL_DAYS) * 24 * 60 * 60 * 1000);
          await tx.subscription.create({
            data: {
              barbershopId: shop.id,
              planId: plan.id,
              status: "TRIALING",
              startDate: new Date(),
              endDate: trialEnd,
            },
          });
        }

        return { shop, ownerId, trialEnd };
      },
      { timeout: 30_000 }
    );

    const { shop, ownerId, trialEnd } = created;

    await createShopWithOwnerRepository.createAuditLog({
      actorId: actor.id,
      shopId: shop.id,
      name,
      whatsapp,
      cnpj,
      actorIp: actor.ip,
    });
    if (ownerId && owner) {
      await createShopWithOwnerRepository.recordOwnerCreation({
        actorId: actor.id,
        ownerId,
        ownerEmail: owner.email,
        shopId: shop.id,
        actorIp: actor.ip,
      });
    }
    if (plan && trialEnd) {
      await createShopWithOwnerRepository.recordSubscriptionCreation({
        actorId: actor.id,
        shopId: shop.id,
        inputPlanId: plan.id,
        trialEnd,
        actorIp: actor.ip,
      });
    }

    // Falha no e-mail não desfaz a criação: `inviteSent=false` + reenvio no detalhe.
    let inviteSent = false;
    if (owner && ownerId && rawInviteToken) {
      try {
        await enqueueEmail({
          kind: "owner_invite",
          ownerName: owner.name,
          barbershopName: shop.name,
          email: owner.email,
          inviteUrl: `${getFrontendUrl()}/convite/${rawInviteToken}`,
          deduplicationKey: `owner-invite-${shop.id}`,
        });
        inviteSent = true;
        await createShopWithOwnerRepository.recordOwnerInvitation({
          actorId: actor.id,
          shopId: shop.id,
          ownerId,
          actorIp: actor.ip,
        });
      } catch (err) {
        logger.error(
          { err, barbershopId: shop.id, ownerId },
          "Falha ao enfileirar convite de dono"
        );
      }
    }

    try {
      await createShopWithOwnerRepository.createAdminNotification({
        shopName: shop.name,
        owner,
        inviteSent,
        shopId: shop.id,
        ownerId,
      });
    } catch (err) {
      logger.warn({ err, barbershopId: shop.id }, "Falha ao criar notificação de novo salão");
    }

    return {
      barbershop: shop as unknown as Record<string, unknown>,
      owner: ownerId && owner ? { id: ownerId, email: owner.email } : undefined,
      subscription:
        plan && trialEnd ? { planId: plan.id, status: "TRIALING", trialEnd } : undefined,
      inviteSent,
    };
  }
}
