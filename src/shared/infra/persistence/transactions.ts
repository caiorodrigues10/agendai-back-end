import { prisma } from "@/libs/prismaClient";
import type { AppTx } from "@/libs/prismaClient";
import type { RlsTransactionOptions } from "@/libs/prismaExtensions";
import type { Prisma } from "@prisma/client";

export type { AppTx };

export function runTransaction<T>(
  operation: (tx: AppTx) => Promise<T>,
  options?: RlsTransactionOptions
) {
  return options === undefined
    ? prisma.$transaction(operation)
    : prisma.$transaction(operation, options);
}

export function queryRows<T>(sql: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) {
  return prisma.$queryRaw<T>(sql, ...values);
}
