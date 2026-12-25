import { setupTrialCardRepository } from "@/modules/subscriptions/infra/persistence/setupTrialCardRepository";
import { inject, injectable } from "tsyringe";

import { AppError } from "@/shared/errors/AppError";
import { AsaasService } from "@/modules/payments/services/AsaasService";
import { TRIAL_DAYS } from "@/shared/constants/subscription";
import { invalidateSubscriptionCache } from "@/shared/infra/http/middlewares/subscriptionAccessCache";
import { encrypt } from "@/shared/utils/encryption";
import { buildSubscriptionResponse } from "../../utils/subscriptionMapper";
import type { AsaasCreditCardInput } from "../../schemas/subscriptionSchemas";

export interface ISetupTrialCardDTO {
  barbershopId?: string;
  planId: string;
  payerEmail: string;
  payerFirstName?: string;
  payerLastName?: string;
  payerIdentification: { type: "CPF" | "CNPJ"; number: string };
  asaasCreditCard: AsaasCreditCardInput;
  remoteIp: string;
}

/**
 * Inicia o trial e tokeniza o cartão na Asaas, na mesma página.
 * O PAN segue só até a tokenização e não é gravado. O cron pós-trial cobra o token.
 */
@injectable()
export class SetupTrialCardUseCase {
  constructor(
    @inject("AsaasService")
    private asaasService: AsaasService
  ) {}

  async execute(
    data: ISetupTrialCardDTO,
    requestingUser: { id: string; role: string; barbershopId?: string | null }
  ) {
    if (requestingUser.role === "EMPLOYEE") {
      throw new AppError("Apenas o dono pode cadastrar o cartão", 403);
    }
    if (!requestingUser.barbershopId && requestingUser.role !== "MASTER_ADMIN") {
      throw new AppError("Usuário sem salão vinculado", 400);
    }

    const barbershopId = requestingUser.role === "MASTER_ADMIN"
      ? data.barbershopId
      : requestingUser.barbershopId;
    if (!barbershopId) throw new AppError("barbershopId é obrigatório", 400);
    const barbershop = await setupTrialCardRepository.findBarbershop(barbershopId);
    if (!barbershop) throw new AppError("Salão não encontrado", 404);
    if (barbershop.adminPlanGrant && !barbershop.adminPlanGrant.revokedAt) {
      throw new AppError(
        "A conta possui um plano de cortesia ativo. Remova a cortesia antes de cadastrar um cartão.",
        409
      );
    }

    const plan = await setupTrialCardRepository.findPlan(data.planId);
    if (!plan) throw new AppError("Plano inválido ou inativo", 400);

    const owner = await setupTrialCardRepository.findUserForOwner(requestingUser.id);

    const cpfCnpj = data.payerIdentification.number.replace(/\D/g, "");
    const customerId = await this.asaasService.ensureCustomer({
      name:
        owner?.name ||
        [data.payerFirstName, data.payerLastName].filter(Boolean).join(" ") ||
        barbershop.name,
      email: data.payerEmail || owner?.email,
      cpfCnpj,
      externalReference: `ag-customer-${barbershopId}`,
    });

    const trialEnd = new Date(barbershop.createdAt);
    trialEnd.setDate(trialEnd.getDate() + TRIAL_DAYS);

    const existing = await setupTrialCardRepository.findSubscriptionForExisting(barbershopId);

    if (existing?.status === "ACTIVE" && existing.asaasCreditCardToken) {
      throw new AppError("Você já possui assinatura ativa com cartão cadastrado.", 409);
    }

    const subscription = existing
      ? await setupTrialCardRepository.updateSubscription({
          existingId: existing.id,
          inputPlanId: plan.id,
          trialEnd,
          customerId,
        })
      : await setupTrialCardRepository.createSubscription({
          barbershopId,
          inputPlanId: plan.id,
          trialEnd,
          customerId,
        });

    await invalidateSubscriptionCache(barbershopId);

    const card = data.asaasCreditCard;
    const holderName =
      card.holderName ||
      [data.payerFirstName, data.payerLastName].filter(Boolean).join(" ") ||
      owner?.name ||
      barbershop.name;

    const tokenized = await this.asaasService.tokenizeCreditCard({
      customer: customerId,
      creditCard: {
        holderName,
        number: card.number,
        expiryMonth: card.expiryMonth,
        expiryYear: card.expiryYear,
        ccv: card.ccv,
      },
      creditCardHolderInfo: {
        name: holderName,
        email: data.payerEmail,
        cpfCnpj,
        postalCode: card.postalCode,
        addressNumber: card.addressNumber,
        phone: card.phone,
      },
      remoteIp: data.remoteIp,
    });

    const encryptedToken = encrypt(tokenized.creditCardToken);
    if (encryptedToken.length > 512) {
      throw new AppError("Token do cartão excedeu o tamanho permitido", 500);
    }

    const last4 = (tokenized.creditCardNumber || card.number).replace(/\D/g, "").slice(-4);
    const saved = await setupTrialCardRepository.updateSubscriptionForSaved({
      subscriptionId: subscription.id,
      encryptedToken,
      last4,
      tokenizedCreditCardBrand: tokenized.creditCardBrand,
    });

    return buildSubscriptionResponse(saved, barbershop.createdAt, TRIAL_DAYS);
  }
}
