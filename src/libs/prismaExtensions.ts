import type { AppTx } from "./prismaClient";
import type { RlsTransactionOptions } from "./prismaRls";

export type { RlsTransactionOptions } from "./prismaRls";

// A carga tardia evita abrir o pool durante a importação de um caso de uso.
export async function rlsTransaction<T>(
  fn: (tx: AppTx) => Promise<T>,
  options?: RlsTransactionOptions
): Promise<T> {
  const { prisma } = await import("./prismaClient");
  return prisma.$transaction(fn, options);
}
