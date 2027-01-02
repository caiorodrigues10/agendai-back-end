import type { AppTx } from "@/libs/prismaClient";
import { appointmentTransactions } from "../infra/appointmentTransactions";
import { AdvisoryLock } from "@/shared/infra/redis/advisoryLock";
import type { ICreateAppointmentDTO } from "../dtos/IAppointmentDTO";
import { assertAppointmentBookable } from "../utils/assertAppointmentBookable";

/** Pontos de injeção do caminho atômico de criação/remarcação. */
export type AppointmentAtomicDeps = {
  bookable: (
    data: ICreateAppointmentDTO,
    tx: AppTx,
    options?: { excludeAppointmentId?: string; bookedComboId?: string }
  ) => Promise<{ durationMinutes: number }>;
  lock: { acquire: (lockId: number) => Promise<() => Promise<void>> };
  tx: <T>(fn: (tx: AppTx) => Promise<T>) => Promise<T>;
};

/**
 * Stubs de unidade (sem Postgres/Redis) — MARCADOR do caminho unitário.
 * `createAppointmentAtomic` curto-circuita para o repositório injetado e o
 * débito de pacote roda fora de transação. Em produção os controllers chamam
 * sem `deps` e sempre executam o caminho real (lock advisory +
 * $transaction + assertAppointmentBookable). Testes de unidade passam este
 * objeto como `deps`.
 */
export const UNIT_TEST_ATOMIC_DEPS: AppointmentAtomicDeps = {
  bookable: async () => ({ durationMinutes: 30 }),
  lock: { acquire: async () => async () => {} },
  tx: async () => {
    throw new Error("UNIT_TEST_ATOMIC_DEPS não deve executar transação real");
  },
};

/** O lock cobre a validação de disponibilidade e toda a gravação do horário. */
export async function runAppointmentTransaction<T>(
  barbershopId: string,
  date: string,
  deps: AppointmentAtomicDeps | undefined,
  work: (tx: AppTx, bookable: AppointmentAtomicDeps["bookable"]) => Promise<T>,
): Promise<T> {
  const lockId = AdvisoryLock.generateLockId(barbershopId, date);
  if (!deps) {
    return appointmentTransactions.withDayLock(lockId, tx => work(tx, assertAppointmentBookable));
  }
  const release = await deps.lock.acquire(lockId);
  try {
    return await deps.tx(tx => work(tx, deps.bookable));
  } finally {
    await release();
  }
}
