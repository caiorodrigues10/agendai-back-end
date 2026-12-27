/** Histórico do envio direto: guarda o resultado da entrega mesmo com a tela fechada. */
import { container } from "tsyringe";
import type { IOutreachWhatsAppProvider, OutreachDelivery } from "@/shared/container/providers/OutreachWhatsAppProvider/IOutreachWhatsAppProvider";
import { sendScope } from "./outreachNumbers";
import { categoryWhere } from "./outreachScope";

const db = async () => (await import("@/libs/prismaClient")).prisma;

const FROM_EVOLUTION: Record<string, OutreachDelivery> = {
  SERVER_ACK: "SENT", SENT: "SENT", DELIVERY_ACK: "DELIVERED", DELIVERED: "DELIVERED",
  READ: "READ", PLAYED: "READ", ERROR: "ERROR",
};
/** De quais estados cada resultado pode vir: a confirmação nunca anda para trás. */
const PREVIOUS: Record<string, string[]> = {
  SENT: ["PENDING"],
  DELIVERED: ["PENDING", "SENT"],
  READ: ["PENDING", "SENT", "DELIVERED"],
  ERROR: ["PENDING", "SENT"],
};

export async function saveManualStatus(providerId: string, status: string): Promise<void> {
  const next = FROM_EVOLUTION[status];
  if (!next) return;
  await (await db()).outreachManualSend.updateMany({
    where: { providerId, status: { in: PREVIOUS[next] } },
    data: { status: next },
  });
}

export async function getManualHistory(channel?: string) {
  const prisma = await db();
  const scope = await sendScope(channel ?? "global");
  const rows = await prisma.outreachManualSend.findMany({
    where: categoryWhere(scope),
    orderBy: { createdAt: "desc" },
    take: 20,
  });
  // Se o aviso da Evolution não chegou, pergunta de novo pelos envios recentes.
  const whatsapp = container.resolve<IOutreachWhatsAppProvider>("OutreachWhatsAppProvider");
  const since = Date.now() - 86_400_000;
  const open = rows
    .filter((r) => r.providerId && (r.status === "PENDING" || r.status === "SENT") && r.createdAt.getTime() > since)
    .slice(0, 5);
  await Promise.all(open.map(async (row) => {
    const status = await whatsapp.getDeliveryStatus?.(row.providerId!, row.category).catch(() => undefined);
    if (!status || !PREVIOUS[status]?.includes(row.status)) return;
    await saveManualStatus(row.providerId!, status);
    row.status = status;
  }));
  return rows.map(({ id, category, phone, name, status, error, createdAt }) => ({ id, category, phone, name, status, error, createdAt }));
}
