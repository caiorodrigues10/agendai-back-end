import { queueAddonTotals } from "@/modules/queue/utils/queueAddons";
import { prisma } from "@/libs/prismaClient";
import { requestContext } from "@/shared/infra/http/requestContext";
import { publishRealtime } from "@/shared/services/realtimeService";
import { shopDateTimeInstant } from "@/modules/financial/ledger/shopTime";

export type OpenQueueItem = {
  id: string;
  status: "WAITING" | "IN_CHAIR";
  customerName: string;
  serviceName: string;
  serviceArea?: string | null;
  price: number;
  appointmentId: string | null;
};

export type OpenDay = {
  queue: OpenQueueItem[];
  appointments: Array<{
    id: string;
    time: string;
    status: "CONFIRMED" | "CHECKED_IN";
    customerName: string;
    serviceName: string;
    price: number;
  }>;
  /** Agendamentos já cobrados pela fila: encerrar de novo duplicaria a receita. */
  billedAppointmentIds: string[];
};

/** Tudo o que está aberto no dia: fila e agenda, sem o limite de página da tela. */
export async function loadOpenDay(barbershopId: string, date: string, timezone: string): Promise<OpenDay> {
  const start = shopDateTimeInstant(date, "00:00", timezone) ?? new Date(`${date}T00:00:00-03:00`);
  return requestContext.run({ barbershopId }, async () => {
    const items = await prisma.queueItem.findMany({
      where: {
        barbershopId,
        joinedAt: { gte: start, lt: new Date(start.getTime() + 86_400_000) },
        status: { in: ["WAITING", "IN_CHAIR", "COMPLETED"] },
      },
      orderBy: { joinedAt: "asc" },
      include: { service: { select: { name: true, price: true, area: true } } },
    });
    const appointments = await prisma.appointment.findMany({
      where: { barbershopId, date: new Date(date), status: { in: ["CONFIRMED", "CHECKED_IN"] } },
      orderBy: { time: "asc" },
      select: {
        id: true,
        time: true,
        status: true,
        customerName: true,
        totalPrice: true,
        service: { select: { name: true, price: true } },
      },
    });
    return {
      queue: items
        .filter((item) => item.status !== "COMPLETED" && !item.archivedAt)
        .map((item) => ({
          id: item.id,
          status: item.status as "WAITING" | "IN_CHAIR",
          customerName: item.customerName,
          serviceName: [item.service?.name ?? "serviço", ...queueAddonTotals(item.addons).names].join(" + "),
          serviceArea: item.service?.area ?? null,
          price: Number(item.service?.price ?? 0) + queueAddonTotals(item.addons).price,
          appointmentId: item.appointmentId,
        })),
      appointments: appointments.map((item) => ({
        id: item.id,
        time: item.time,
        status: item.status as "CONFIRMED" | "CHECKED_IN",
        customerName: item.customerName,
        serviceName: item.service?.name ?? "serviço",
        price: Number(item.totalPrice ?? item.service?.price ?? 0),
      })),
      billedAppointmentIds: items
        .filter((item) => item.status === "COMPLETED" && item.appointmentId)
        .map((item) => item.appointmentId as string),
    };
  });
}

/** Tira da fila sem cobrar e sem mandar mensagem ao cliente. */
export async function dropFromQueue(
  barbershopId: string,
  where: { id: string } | { appointmentId: string },
  reason: string
): Promise<void> {
  await requestContext.run({ barbershopId }, () =>
    prisma.queueItem.updateMany({
      where: { ...where, barbershopId, status: { in: ["WAITING", "IN_CHAIR"] } },
      data: { status: "CANCELLED", archivedAt: new Date(), archiveReason: reason },
    })
  );
  publishRealtime(barbershopId, "queue:changed");
}
