import { evaluateSubscriptionAccess } from "@/shared/services/accessPolicy";

/**
 * Acesso do estabelecimento ao assistente.
 *
 * Mesma regra do middleware `checkSubscription` (fonte única em
 * `shared/services/accessPolicy`): salão ativo, concessão de plano do admin
 * (`adminPlanGrant` não revogado), trial de 30 dias sem cartão ou assinatura
 * paga. Sem acesso, o bot avisa e não executa nada.
 */
export async function hasOwnerBotAccess(barbershopId: string): Promise<boolean> {
  const decision = await evaluateSubscriptionAccess(barbershopId);
  return decision.allowed;
}
