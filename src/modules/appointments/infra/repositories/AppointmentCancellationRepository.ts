import { Prisma } from "@prisma/client";
import { prisma, type AppTx } from "@/libs/prismaClient";
import { restoreClientPackageInTx } from "@/modules/packages/utils/clientPackageCredits";
import { refundPromotionUsages } from "@/modules/pricingEngine/appointmentPricing";
import type { IAppointmentCancellationRepository } from "../../repositories/IAppointmentCancellationRepository";

/**
 * Cancelamento transacional (Postgres).
 *
 * Tudo numa única transação: status do agendamento, devolução do pacote e
 * devolução do uso das promoções. Se qualquer parte falhar, nada é aplicado.
 */
export class AppointmentCancellationRepository
  implements IAppointmentCancellationRepository
{
  async cancel(
    appointmentId: string,
    options: {
      restoreClientPackageId?: string | null;
      cancellationSource?: "STAFF" | "CUSTOMER" | "SYSTEM";
      cancellationReason?: string | null;
    } = {}
  ): Promise<void> {
    await prisma.$transaction(async (tx: AppTx) => {
      await tx.appointment.update({
        where: { id: appointmentId },
        data: {
          status: "CANCELLED",
          canceledAt: new Date(),
          cancellationSource: options.cancellationSource ?? "STAFF",
          cancellationReason: options.cancellationReason?.slice(0, 300) ?? null,
        },
      });

      if (options.restoreClientPackageId) {
        // O utilitário de pacotes tipa o `tx` como `Prisma.TransactionClient`
        // (Prisma puro); o cliente estendido pela extensão de RLS é o mesmo
        // objeto em runtime.
        await restoreClientPackageInTx(
          tx as unknown as Prisma.TransactionClient,
          options.restoreClientPackageId,
          1
        );
      }

      // Cancelamento devolve o uso das promoções (o limite volta a valer).
      await refundPromotionUsages(tx, appointmentId);
    });
  }
}
