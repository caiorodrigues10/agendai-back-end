import type { AppTx } from "@/shared/infra/persistence/transactions";
import { AppError } from "@/shared/errors/AppError";

export type VisitProcedure = {
  title: string;
  formula?: string;
  details?: string;
  serviceName?: string;
  professionalName?: string;
};

export async function saveVisitProcedure(
  tx: AppTx,
  visit: { barbershopId: string; clientId: string | null; occurredAt: Date } &
    ({ queueItemId: string } | { appointmentId: string }),
  procedure: VisitProcedure | undefined,
  onCredit: boolean,
) {
  if (!visit.clientId && (procedure || onCredit)) {
    throw new AppError("Vincule o cliente antes de concluir o atendimento com fiado ou ficha técnica.", 422);
  }
  if (!procedure || !visit.clientId) return;
  await tx.clientProcedureRecord.create({
    data: {
      ...visit,
      clientId: visit.clientId,
      professionalName: procedure.professionalName || "Profissional",
      title: procedure.title,
      details: procedure.details,
      formula: procedure.formula,
      serviceName: procedure.serviceName,
    },
  });
}
