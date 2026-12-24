import { prisma } from "@/libs/prismaClient";
import { InventoryEngine } from "@/modules/products/infra/InventoryEngine";
import { assertProductPermission } from "@/modules/products/permissions";
import { assertProductsInventoryCapability } from "@/shared/constants/productsInventory";
import { aiPhoneCandidates } from "@/modules/whatsappAi/whatsappAiPhone";
import type { ReservationPaymentMethod } from "./productReservationSchemas";
import type { ProductReservationRow } from "./productReservationRepository";

export type ReservationActor = { id: string; role: string; barbershopId: string };

export const reservationSaleKey = (reservationId: string) => `reservation:${reservationId}`;

export async function assertCanSellReservation(actor: ReservationActor): Promise<void> {
  await assertProductsInventoryCapability(actor.barbershopId, actor.role as never);
  await assertProductPermission(actor as never, actor.barbershopId, "RETAIL_SELL");
}

/**
 * Registra a venda da reserva retirada (baixa estoque e lança no caixa).
 * O preço é o congelado na reserva, por isso a sobrescrita é permitida aqui.
 */
export async function registerReservationSale(
  reservation: ProductReservationRow,
  actor: ReservationActor,
  paymentMethod: ReservationPaymentMethod
): Promise<void> {
  const client = await prisma.salonClient.findFirst({
    where: {
      barbershopId: reservation.barbershopId,
      normalizedWhatsapp: { in: aiPhoneCandidates(reservation.whatsapp) },
    },
    select: { id: true },
  });
  await new InventoryEngine().createRetailSale({
    barbershopId: reservation.barbershopId,
    soldById: actor.id,
    clientId: client?.id ?? null,
    paymentMethod,
    items: [
      {
        productId: reservation.productId,
        quantity: reservation.quantity,
        unitPrice: reservation.unitPrice,
      },
    ],
    idempotencyKey: reservationSaleKey(reservation.id),
    allowPriceOverride: true,
    customerName: reservation.customerName,
    whatsapp: reservation.whatsapp,
  });
}

export async function hasReservationSale(barbershopId: string, reservationId: string) {
  const sale = await prisma.retailSale.findUnique({
    where: {
      barbershopId_idempotencyKey: {
        barbershopId,
        idempotencyKey: reservationSaleKey(reservationId),
      },
    },
    select: { id: true },
  });
  return Boolean(sale);
}
