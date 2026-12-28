import { prisma } from "@/libs/prismaClient";
import { enqueueWhatsApp } from "@/shared/infra/queue";
import { hasOwnerBotAccess } from "@/modules/whatsappOwnerBot/ownerBotSubscription";
import { publishRealtime } from "@/shared/services/realtimeService";
import { requestContext } from "@/shared/infra/http/requestContext";
import { OwnerBotRepository } from "@/modules/whatsappOwnerBot/ownerBotRepository";
import {
  getOwnerBotPreferences,
  shouldSendOwnerAlert,
} from "@/modules/whatsappOwnerBot/ownerBotPreferences";
import { getModuleLogger } from "@/shared/utils/logger";
import { notifyClientReservation, type ReservationNotice } from "./reservationClientNotify";
import { sanitizeCustomerName } from "./reservationNotify";

const logger = getModuleLogger("productReservations:lifecycle");

const HOUR = 60 * 60 * 1000;
/** Cobre a pausa noturna do cron (20h30 às 8h). */
const REMINDER_WINDOW_MS = 14 * HOUR;
/** Vencidas há mais que isto (acúmulo antigo) mudam de status sem aviso. */
const EXPIRY_NOTICE_MS = 24 * HOUR;
const BATCH = 200;

const select = {
  id: true,
  barbershopId: true,
  quantity: true,
  unitPrice: true,
  whatsapp: true,
  customerName: true,
  expiresAt: true,
  createdAt: true,
  product: { select: { name: true } },
  barbershop: { select: { name: true, timezone: true, whatsapp: true, active: true } },
} as const;

type Row = {
  id: string;
  barbershopId: string;
  quantity: number;
  unitPrice: number;
  whatsapp: string;
  customerName: string;
  expiresAt: Date;
  createdAt: Date;
  product: { name: string };
  barbershop: { name: string; timezone: string; whatsapp: string | null; active: boolean };
};

const notice = (row: Row): ReservationNotice => ({
  ...row,
  productName: row.product.name,
  shopName: row.barbershop.name,
  timezone: row.barbershop.timezone || "America/Sao_Paulo",
});

async function notifyShopExpired(row: Row): Promise<void> {
  try {
    const instanceName = process.env.EVOLUTION_INSTANCE_NAME?.trim();
    if (!instanceName || !row.barbershop.whatsapp) return;
    const prefs = await getOwnerBotPreferences(new OwnerBotRepository(), row.barbershopId).catch(
      () => null
    );
    if (prefs && !shouldSendOwnerAlert(prefs)) return;
    await enqueueWhatsApp({
      phone: row.barbershop.whatsapp,
      message: `*Reserva vencida*\n\n${row.quantity}× ${row.product.name} — ${sanitizeCustomerName(row.customerName)}\nO produto voltou a ficar disponível.`,
      instanceName,
      deduplicationKey: `product-reservation:${row.id}:shop-expired`,
      notificationType: "PRODUCT_RESERVATION_EXPIRED_SHOP",
      barbershopId: row.barbershopId,
      sourceType: "PRODUCT_RESERVATION",
      sourceId: row.id,
    });
  } catch (err) {
    logger.warn({ err, reservationId: row.id }, "Falha ao avisar o salão sobre reserva vencida");
  }
}

export async function processReservationDeadlines(now = new Date()) {
  let expired = 0;
  let reminded = 0;

  const overdue = (await prisma.productReservation.findMany({
    where: { status: "RESERVED", expiresAt: { lte: now } },
    select,
    orderBy: { expiresAt: "asc" },
    take: BATCH,
  })) as Row[];
  for (const row of overdue) {
    await requestContext.run({ barbershopId: row.barbershopId }, async () => {
      const { count } = await prisma.productReservation.updateMany({
        where: { id: row.id, status: "RESERVED" },
        data: { status: "EXPIRED" },
      });
      if (!count) return;
      expired += 1;
      publishRealtime(row.barbershopId, "reservations:changed");
      if (!row.barbershop.active || now.getTime() - row.expiresAt.getTime() > EXPIRY_NOTICE_MS) return;
      if (!(await hasOwnerBotAccess(row.barbershopId).catch(() => true))) return;
      await notifyClientReservation("expired", notice(row));
      await notifyShopExpired(row);
    });
  }

  const ending = (await prisma.productReservation.findMany({
    where: {
      status: "RESERVED",
      reminderSentAt: null,
      expiresAt: { gt: now, lte: new Date(now.getTime() + REMINDER_WINDOW_MS) },
      // Quem acabou de reservar já recebeu o prazo na confirmação.
      createdAt: { lte: new Date(now.getTime() - HOUR) },
      barbershop: { active: true },
    },
    select,
    orderBy: { expiresAt: "asc" },
    take: BATCH,
  })) as Row[];
  for (const row of ending) {
    await requestContext.run({ barbershopId: row.barbershopId }, async () => {
      const { count } = await prisma.productReservation.updateMany({
        where: { id: row.id, status: "RESERVED", reminderSentAt: null },
        data: { reminderSentAt: now },
      });
      if (!count) return;
      if (!(await hasOwnerBotAccess(row.barbershopId).catch(() => true))) return;
      reminded += 1;
      await notifyClientReservation("reminder", notice(row));
    });
  }

  return { expired, reminded };
}
