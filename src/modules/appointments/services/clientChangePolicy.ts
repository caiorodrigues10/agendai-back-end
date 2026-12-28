import { prisma } from "@/libs/prismaClient";
import { requestContext } from "@/shared/infra/http/requestContext";

/** O que o cliente pode mudar sozinho (link do site e WhatsApp). */
export type ClientChangePolicy = { cancel: boolean; reschedule: boolean };

const ALLOW_ALL: ClientChangePolicy = { cancel: true, reschedule: true };

/**
 * Serve para montar as mensagens. Se a leitura falhar, assume liberado: quem
 * barra de fato é o PublicAppointmentManagementUseCase.
 */
export async function getClientChangePolicy(barbershopId: string): Promise<ClientChangePolicy> {
  try {
    const row = await requestContext.run({ barbershopId }, () =>
      prisma.appointmentPolicy.findUnique({
        where: { barbershopId },
        select: { allowPublicCancellation: true, allowPublicReschedule: true },
      })
    );
    return {
      cancel: row?.allowPublicCancellation ?? true,
      reschedule: row?.allowPublicReschedule ?? true,
    };
  } catch {
    return ALLOW_ALL;
  }
}

export async function setClientChangePolicy(
  barbershopId: string,
  patch: Partial<ClientChangePolicy>
): Promise<void> {
  const data = {
    ...(patch.cancel === undefined ? {} : { allowPublicCancellation: patch.cancel }),
    ...(patch.reschedule === undefined ? {} : { allowPublicReschedule: patch.reschedule }),
  };
  await requestContext.run({ barbershopId }, () =>
    prisma.appointmentPolicy.upsert({
      where: { barbershopId },
      create: { barbershopId, ...data },
      update: data,
    })
  );
}
