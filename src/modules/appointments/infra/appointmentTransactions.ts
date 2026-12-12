import { prisma, type AppTx } from "@/libs/prismaClient";

/** Adaptador PostgreSQL usado quando o caso de uso não injeta uma transação. */
export const appointmentTransactions = {
  withDayLock<T>(lockId: number, work: (tx: AppTx) => Promise<T>): Promise<T> {
    // O pool pode escolher outra conexão para um unlock separado. A trava da
    // transação usa a mesma conexão da gravação e termina no commit ou rollback.
    return prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${BigInt(lockId)}::bigint)`;
      return work(tx);
    });
  },
  tx<T>(work: (tx: AppTx) => Promise<T>): Promise<T> {
    return prisma.$transaction(work);
  },
};
