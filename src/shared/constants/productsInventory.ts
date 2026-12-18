import { evaluateProductsInventoryAccess, accessError } from "@/shared/services/accessPolicy";

/**
 * Garante a capacidade de catálogo/estoque/vendas de produtos (plano Pro).
 *
 * Adaptador de `shared/services/accessPolicy` — a mesma regra que os
 * middlewares e o assistente de WhatsApp aplicam.
 */
export async function assertProductsInventoryCapability(
  barbershopId: string,
  role?: string
): Promise<void> {
  const decision = await evaluateProductsInventoryAccess(barbershopId, role);
  if (decision.allowed) return;
  throw accessError(decision);
}
