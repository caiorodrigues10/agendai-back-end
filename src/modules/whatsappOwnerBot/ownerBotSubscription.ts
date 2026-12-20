import { evaluateBarbershopAccess } from "@/shared/services/barbershopAccessPolicy";

/**
 * Compatibilidade com os callers que só precisam de um booleano.
 *
 * A regra completa (grant, trial, assinatura e bloqueio de CPF) vive na
 * política compartilhada. O serviço do bot usa a decisão completa para
 * mostrar a causa correta ao dono.
 */
export async function hasOwnerBotAccess(barbershopId: string): Promise<boolean> {
  const decision = await evaluateBarbershopAccess({
    barbershopId,
    requirements: ["SUBSCRIPTION"],
  });
  return decision.allowed;
}
