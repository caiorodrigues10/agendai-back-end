import { evaluateBarbershopAccess } from "@/shared/services/barbershopAccessPolicy";

/**
 * Acesso do salão ao atendente de IA.
 *
 * Mesma regra do assistente do dono: teste grátis, assinatura paga ou plano
 * liberado pelo admin. Venceu, o atendente não responde até assinar ou renovar.
 */
export async function hasWhatsAppAiAccess(barbershopId: string): Promise<boolean> {
  const decision = await evaluateBarbershopAccess({ barbershopId, requirements: ["SUBSCRIPTION"] });
  return decision.allowed;
}
