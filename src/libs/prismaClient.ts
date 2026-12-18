import { Pool } from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, Prisma } from "@prisma/client";
import { requestContext } from "@/shared/infra/http/requestContext";
import {
  createRlsExtension,
  insideRlsTx,
  RLS_MAX_WAIT_MS,
  RLS_TIMEOUT_MS,
  type RlsTransactionOptions,
} from "./prismaRls";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error("DATABASE_URL não configurada");
}

const isProduction = process.env.NODE_ENV === "production";
const hasSslMode = /[?&]sslmode=/i.test(connectionString);
let poolConnectionString = connectionString;
if (hasSslMode) {
  const parsed = new URL(connectionString);
  parsed.searchParams.delete("sslmode");
  parsed.searchParams.delete("uselibpqcompat");
  poolConnectionString = parsed.toString();
}
const pool = new Pool({
  connectionString: poolConnectionString,
  max: Number(process.env.DB_POOL_MAX ?? 10),
  idleTimeoutMillis: Number(process.env.DB_IDLE_TIMEOUT_MS ?? 30_000),
  connectionTimeoutMillis: Number(process.env.DB_CONNECTION_TIMEOUT_MS ?? 10_000),
  ssl:
    isProduction || hasSslMode
      ? { rejectUnauthorized: process.env.DB_SSL_REJECT_UNAUTHORIZED === "true" }
      : undefined,
});

/** `PrismaPg` 6.x aceita `pg.Pool` no construtor — nenhum cast é necessário. */
const adapter = new PrismaPg(pool);

const clienteBase = new PrismaClient({ adapter });

/**
 * Aplica a extensão RLS no cliente base. Função nomeada (e não `as any`)
 * porque o tipo do cliente estendido é derivado por `ReturnType`, garantindo
 * que `prisma` e `AppPrisma` nunca fiquem dessincronizados.
 */
function createPrisma(cliente: PrismaClient) {
  return cliente.$extends(createRlsExtension(cliente));
}

/** Tipo do cliente Prisma com a extensão RLS — use para injeção/mocks. */
export type AppPrisma = ReturnType<typeof createPrisma>;

/**
 * Cliente dentro de `prisma.$transaction(async tx => …)`: mesmo `Omit` que o
 * Prisma aplica (`ITXClientDenyList`). Use para anotar `tx` e para parâmetros
 * que aceitam tanto o cliente completo quanto o transacional.
 */
export type AppTx = Omit<
  AppPrisma,
  "$connect" | "$disconnect" | "$on" | "$transaction" | "$use" | "$extends"
>;

export const prisma: AppPrisma = aplicarGuardAtomico(createPrisma(clienteBase));

/**
 * Fecha o cliente Prisma e o pool `pg` externo.
 *
 * O `PrismaPg` 6.x não encerra um `Pool` fornecido pelo chamador em
 * `$disconnect()`. Em CLI, o timer de idle do pool manteria o processo vivo por
 * ~30 s mesmo depois de todo o trabalho concluído. O servidor encerra o
 * processo explicitamente e continua usando `prisma.$disconnect()`.
 */
export async function disconnectPrisma(): Promise<void> {
  await prisma.$disconnect();
  await pool.end();
}

export { Prisma };

/**
 * Transação de negócio com RLS habilitado na MESMA conexão.
 *
 * A extensão acima roteia cada operação de modelo para um `prisma.$transaction`
 * próprio (outra conexão do pool). Isso é seguro para operações isoladas, mas
 * dentro de uma transação interativa que segura `SELECT ... FOR UPDATE` causa
 * deadlock: a escrita roteada espera pela trava desta transação, o timeout de 5s
 * estoura e o commit vira P2028 "Transaction already closed" (verificado em
 * 2026-10-01: adjust/sale/receipt retornando 500; mesmo motivo documentado em
 * `productReservationRepository.createReserved`).
 *
 * Usa `insideRlsTx` para a extensão NÃO rerotear as operações do `tx` e seta o
 * GUC de RLS uma única vez no início da transação (escopo local ao tx).
 * Uso: `rlsTransaction(async (tx) => { ... })` — sempre com `tx.*` por dentro;
 * qualquer uso do `prisma` global dentro do callback escapa da transação.
 */
export async function rlsTransaction<T>(
  fn: (tx: AppTx) => Promise<T>,
  options?: RlsTransactionOptions
): Promise<T> {
  const barbershopId = requestContext.getStore()?.barbershopId ?? "";

  return insideRlsTx.run(true, () =>
    prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`
          SELECT set_config('app.current_barbershop_id', ${barbershopId}, TRUE),
                 set_config('app.rls_initialized', 'on', TRUE),
                 set_config('app.current_user_id', ${requestContext.getStore()?.userId ?? ""}, TRUE)
        `;
        return fn(tx);
      },
      {
        ...(options?.isolationLevel ? { isolationLevel: options.isolationLevel } : {}),
        maxWait: options?.maxWait ?? RLS_MAX_WAIT_MS,
        timeout: options?.timeout ?? RLS_TIMEOUT_MS,
      }
    )
  );
}

/**
 * Embrulha o `$transaction` do cliente estendido para que o callback-form seja
 * ATÔMICO e rode com o GUC de RLS na MESMA conexão.
 *
 * Por quê: a extensão acima reroteia cada operação de model para o SEU
 * `prisma.$transaction` quando `insideRlsTx` não está setado. Por isso
 * `prisma.$transaction(async tx => …)` NÃO era atômico — cada escrita
 * commitava sozinha em outra conexão. Medido em 2026-10-10 contra o Postgres
 * local: com o callback-form cru, 1 escrita sobrevivia à falha da transação;
 * com `rlsTransaction`, 0 sobreviviam (rollback total).
 *
 * O embrulho delega o callback-form ao `rlsTransaction` (mesma conexão + GUC).
 * O array-form (`$transaction([op1, op2])`) continua passando direto: as
 * promessas já estão presas ao cliente e não podem ser reatribuídas ao `tx` —
 * os sites multi-write precisam ser convertidos para `rlsTransaction`.
 *
 * Proteção de reentrância: `rlsTransaction` chama o `$transaction` por baixo;
 * se o embrulho estiver ativo (store setado), delega ao original.
 */
function aplicarGuardAtomico<T extends object>(cliente: T): T {
  const alvo = cliente as unknown as {
    $transaction: (arg: unknown, opts?: unknown) => Promise<unknown>;
  };
  const original = alvo.$transaction.bind(alvo);

  alvo.$transaction = (arg: unknown, opts?: unknown) => {
    if (typeof arg !== "function") {
      return opts === undefined ? original(arg) : original(arg, opts);
    }
    if (insideRlsTx.getStore()) {
      return original(arg, opts);
    }
    return rlsTransaction(
      arg as (tx: AppTx) => Promise<unknown>,
      opts as RlsTransactionOptions | undefined
    );
  };

  return cliente;
}
