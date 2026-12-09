/**
 * Regras de acesso pós-cadastro:
 * - Sem assinatura: trial de 30 dias liberado automaticamente, sem cartão.
 * - TRIALING (com ou sem cartão vaulted) durante o calendário de trial → liberado.
 * - ACTIVE (ou CANCELED com período pago) → liberado.
 * - Depois do trial, sem ACTIVE / período pago → bloqueado nas APIs (402).
 *   Login não usa este bloqueio (emite JWT para o dono poder assinar).
 * - Cartão Asaas vaulted é opcional (antecipar débito pós-trial); não é porta de entrada.
 */

export function hasVaultedCard(sub: {
	asaasCreditCardToken?: string | null
}): boolean {
	return Boolean(sub.asaasCreditCardToken)
}

/** CPF só é bloqueado em inadimplência real, não só porque o trial calendário acabou. */
export function shouldBlockOwnerCpfsOnDeniedAccess(
	status?: string | null,
): boolean {
	return status === 'PAST_DUE' || status === 'UNPAID'
}

/** An explicit admin extension can lengthen, but never shorten, the free calendar. */
export function effectiveTrialEnd(
	subscription: { status: string; endDate?: Date | null } | null | undefined,
	calendarEnd: Date,
): Date {
	return subscription?.status === 'TRIALING' && subscription.endDate && subscription.endDate > calendarEnd
		? subscription.endDate
		: calendarEnd
}

export function subscriptionGrantsAccess(
	subscription:
		| {
				status: string
				endDate?: Date | null
				asaasCreditCardToken?: string | null
		  }
		| null
		| undefined,
	now: Date,
	trialEnd: Date,
): { allowed: boolean; cardRequired: boolean } {
	// O período gratuito pertence ao salão, não à assinatura criada durante ele.
	// Portanto, cancelar uma assinatura opcional não pode retirar os dias de trial
	// que ainda restam. Inadimplência real continua bloqueando o acesso.
	if (
		now <= effectiveTrialEnd(subscription, trialEnd) &&
		subscription?.status !== 'PAST_DUE' &&
		subscription?.status !== 'UNPAID'
	) {
		return { allowed: true, cardRequired: false }
	}

	if (!subscription) {
		return { allowed: false, cardRequired: false }
	}

	const hasPaidPeriodLeft =
		subscription.status === 'CANCELED' &&
		subscription.endDate != null &&
		subscription.endDate > now

	if (subscription.status === 'ACTIVE') {
		if (subscription.endDate != null && subscription.endDate <= now) {
			return { allowed: false, cardRequired: false }
		}
		return { allowed: true, cardRequired: false }
	}

	if (hasPaidPeriodLeft) {
		return { allowed: true, cardRequired: false }
	}

	return { allowed: false, cardRequired: false }
}
