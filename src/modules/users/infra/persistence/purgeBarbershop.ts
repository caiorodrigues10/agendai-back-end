import { runTransaction } from "@/shared/infra/persistence/transactions";
import { deleteEvolutionInstance } from "@/shared/services/evolutionApiService";

// A ordem importa: estas tabelas travam (Restrict) a exclusão de serviços, produtos, planos e usuários,
// ou não têm chave estrangeira para o salão.
const TABLES = [
  "retailSaleRefundLine", "retailSaleRefund", "retailSaleLine", "inventoryReceiptItem",
  "stockMovement", "appointmentProductReservation", "appointmentAddon",
  "clientRecurringPackage", "commissionEntry", "queueItem", "appointmentItem", "appointment",
  "clientPackage", "servicePackage", "caseTimeEntry", "calendarBlock", "appointmentSeries",
  "auditLog", "fiadoAdjustment", "financialCorrectionLog", "loyaltyLedgerEntry", "npsResponse",
  "importRowResult", "importCreatedEntity", "userSession", "blockedEntity",
];

/** Apaga o salão, a equipe e todos os dados. Irreversível. */
export async function purgeBarbershop(barbershopId: string): Promise<void> {
  const instance = await runTransaction(
    async (tx) => {
      const shop = await tx.barbershop.findUnique({
        where: { id: barbershopId },
        select: { evolutionInstanceName: true },
      });
      await tx.recurringPackageUsage.deleteMany({ where: { benefit: { plan: { barbershopId } } } });
      for (const table of TABLES) {
        await (tx as any)[table].deleteMany({ where: { barbershopId } });
      }
      await tx.user.deleteMany({ where: { barbershopId } });
      await tx.barbershop.delete({ where: { id: barbershopId } });
      return shop?.evolutionInstanceName;
    },
    { timeout: 60_000 }
  );
  if (instance) await deleteEvolutionInstance(instance).catch(() => undefined);
}
