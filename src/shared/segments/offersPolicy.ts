import { prisma } from "@/libs/prismaClient";
import { AppError } from "@/shared/errors/AppError";
import { isAdvertisingRestricted } from "./advertising";
import type { BusinessSegment } from "@prisma/client";

/**
 * Política de combos e promoções por segmento.
 *
 * Segmentos com `advertisingRestricted` (LAW_FIRM) não fazem divulgação
 * comercial: combos e promoções ficam **indisponíveis**. A API responde 403
 * com mensagem clara e a UI esconde o menu — nunca há chamada de rede.
 *
 * A regra vive na config do segmento (`advertisingRestricted`), como o resto do
 * produto — nunca em `if (segment === ...)` espalhado.
 */

/** Segmento do salão (usado para liberar/bloquear combos e promoções). */
export async function getOffersSegment(barbershopId: string): Promise<BusinessSegment | null> {
  const shop = await prisma.barbershop.findUnique({
    where: { id: barbershopId },
    select: { businessSegment: true },
  });
  return shop?.businessSegment ?? null;
}

/** O salão pode usar combos e promoções? */
export async function areOffersAvailable(barbershopId: string): Promise<boolean> {
  return !isAdvertisingRestricted(await getOffersSegment(barbershopId));
}

/** Garante que o salão pode usar combos e promoções (lança 403 se não). */
export async function assertOffersAvailable(barbershopId: string): Promise<void> {
  if (await areOffersAvailable(barbershopId)) return;
  throw new AppError(
    "Combos e promoções não estão disponíveis para este segmento",
    403,
    undefined,
    "OFFERS_NOT_AVAILABLE"
  );
}
