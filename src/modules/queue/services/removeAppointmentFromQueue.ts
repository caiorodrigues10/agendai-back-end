import { prisma } from "@/libs/prismaClient";
import { requestContext } from "@/shared/infra/http/requestContext";
import { publishRealtime } from "@/shared/services/realtimeService";
import { getModuleLogger } from "@/shared/utils/logger";

const logger = getModuleLogger("queue:appointment-sync");

/**
 * Horário encerrado, cancelado ou com falta não pode continuar na fila.
 * Nunca lança: o agendamento já foi gravado quando isto roda.
 */
export async function removeAppointmentFromQueue(
  barbershopId: string,
  appointmentId: string,
  reason: string
): Promise<void> {
  try {
    const { count } = await requestContext.run({ barbershopId }, async () =>
      prisma.queueItem.updateMany({
        where: { barbershopId, appointmentId, status: { in: ["WAITING", "IN_CHAIR"] } },
        data: { status: "CANCELLED", archivedAt: new Date(), archiveReason: reason },
      })
    );
    if (count > 0) publishRealtime(barbershopId, "queue:changed");
  } catch (err) {
    logger.warn({ err, appointmentId, barbershopId }, "Não foi possível tirar o horário da fila");
  }
}
