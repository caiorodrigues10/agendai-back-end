import { prisma } from "@/libs/prismaClient";
import { enqueueWhatsApp } from "@/shared/infra/queue";
import { normalizeWhatsAppPhone } from "@/shared/services/evolutionApiService";
import { hashNotificationDestination } from "@/modules/notifications/services/notificationSecurity";
import { isDemoTenant } from "@/modules/appointments/services/notifyClientCancellation";
import { getModuleLogger } from "@/shared/utils/logger";
import type { NotificationType } from "@/modules/notifications/services/notificationRegistry";

const logger = getModuleLogger("productReservations:client-notify");

export type ReservationNoticeKind = "confirmed" | "canceled" | "reminder" | "expired";

export type ReservationNotice = {
  id: string;
  barbershopId: string;
  shopName: string;
  timezone: string;
  productName: string;
  quantity: number;
  unitPrice: number;
  whatsapp: string;
  customerName: string;
  expiresAt: Date;
};

const TYPES: Record<ReservationNoticeKind, NotificationType> = {
  confirmed: "PRODUCT_RESERVATION_CONFIRMATION",
  canceled: "PRODUCT_RESERVATION_CANCELED",
  reminder: "PRODUCT_RESERVATION_REMINDER",
  expired: "PRODUCT_RESERVATION_EXPIRED",
};

export function formatPickupDeadline(value: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone,
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(value);
}

export function buildReservationMessage(kind: ReservationNoticeKind, r: ReservationNotice): string {
  const name = r.customerName.replace(/<[^>]*>|[\r\n*]/g, " ").trim().split(/\s+/)[0] || "cliente";
  const item = `${r.quantity}× ${r.productName}`;
  const total = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(
    r.quantity * r.unitPrice
  );
  const until = formatPickupDeadline(r.expiresAt, r.timezone);
  const hint = "Para consultar ou cancelar, envie *minhas reservas*.";
  const body: Record<ReservationNoticeKind, string> = {
    confirmed: `✅ Reserva confirmada em *${r.shopName}*\n\n${item}\nTotal: ${total} (pagamento na retirada)\nRetire até ${until}.\n\n${hint}`,
    canceled: `Sua reserva de ${item} em *${r.shopName}* foi cancelada.`,
    reminder: `⏰ Sua reserva de ${item} em *${r.shopName}* vence em ${until}.\n\n${hint}`,
    expired: `O prazo da sua reserva de ${item} em *${r.shopName}* terminou e o produto voltou ao estoque. Se ainda quiser, reserve novamente.`,
  };
  return `Olá, ${name}!\n\n${body[kind]}`;
}

/** Melhor esforço: falha no aviso nunca desfaz a operação na reserva. */
export async function notifyClientReservation(
  kind: ReservationNoticeKind,
  r: ReservationNotice
): Promise<void> {
  try {
    const instanceName = process.env.EVOLUTION_INSTANCE_NAME?.trim();
    const phone = normalizeWhatsAppPhone(r.whatsapp);
    if (!instanceName || !phone || isDemoTenant(r.barbershopId)) return;

    const suppressed = await prisma.notificationSuppression.findFirst({
      where: {
        scopeKey: { in: ["global", r.barbershopId] },
        channel: "WHATSAPP",
        destinationHash: hashNotificationDestination(phone),
        active: true,
      },
      select: { id: true },
    });
    if (suppressed) return;

    await enqueueWhatsApp({
      phone,
      message: buildReservationMessage(kind, r),
      instanceName,
      deduplicationKey: `product-reservation:${r.id}:client:${kind}`,
      notificationType: TYPES[kind],
      barbershopId: r.barbershopId,
      sourceType: "PRODUCT_RESERVATION",
      sourceId: r.id,
    });
  } catch (err) {
    logger.warn({ err, reservationId: r.id, kind }, "Falha ao avisar o cliente sobre a reserva");
  }
}
