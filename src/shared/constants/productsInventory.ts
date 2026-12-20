import { AppError } from "@/shared/errors/AppError";
import {
  evaluateProductsInventoryAccess,
  getBarbershopAccessSnapshot,
} from "@/shared/services/barbershopAccessPolicy";

/**
 * Compatibilidade para callers que já conhecem esta função.
 *
 * A regra real está na política compartilhada; aqui só traduzimos a decisão
 * para `AppError` no formato histórico.
 */
export async function assertProductsInventoryCapability(
  barbershopId: string,
  role?: string
): Promise<void> {
  if (role === "MASTER_ADMIN") return;

  const snapshot = await getBarbershopAccessSnapshot(barbershopId);
  if (!snapshot) throw new AppError("Salão não encontrado", 404);

  const access = evaluateProductsInventoryAccess(snapshot, new Date());
  if (access.allowed) return;

  throw new AppError(
    JSON.stringify({
      code: access.code,
      message: access.message,
      ...(access.details ?? {}),
    }),
    access.statusCode
  );
}
