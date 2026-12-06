/**
 * Porta de cancelamento de agendamento.
 *
 * O cancelamento é uma operação **composta** e precisa ser atômica:
 *
 *  1. `appointments.status = 'CANCELLED'`;
 *  2. devolução do pacote do cliente (quando o agendamento consumiu sessão);
 *  3. devolução do uso das promoções aplicadas (`voucher_usages.cancelled_at`
 *     + decremento de `vouchers.used_count`), para que o limite volte a valer.
 *
 * Mantê-lo atrás de uma porta permite que os testes unitários usem o
 * repositório injetado (mock, sem Postgres) sem perder o caminho real —
 * transação única — na aplicação e nos testes de integração.
 */
export interface IAppointmentCancellationRepository {
  /**
   * @param appointmentId Agendamento a cancelar.
   * @param options.restoreClientPackageId Pacote a devolver (null = não devolver).
   * @param options.cancellationSource Origem do cancelamento (STAFF | CUSTOMER | SYSTEM).
   * @param options.cancellationReason Motivo do cancelamento (máx. 300 chars, opcional).
   */
  cancel(
    appointmentId: string,
    options?: {
      restoreClientPackageId?: string | null;
      cancellationSource?: "STAFF" | "CUSTOMER" | "SYSTEM";
      cancellationReason?: string | null;
    }
  ): Promise<void>;
}
