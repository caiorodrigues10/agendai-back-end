import type { AppTx } from "./prismaClient";
import { AsyncLocalStorage } from "node:async_hooks";
import { Prisma } from "@prisma/client";
import { requestContext } from "@/shared/infra/http/requestContext";

function modelDelegateKey(model: string): string {
  return model.charAt(0).toLowerCase() + model.slice(1);
}

/**
 * Shape do delegate de um model dentro da transação, acessado por chave
 * dinâmica (`tx[modelDelegateKey(model)]`). O cast estreito é necessário
 * porque `Prisma.TransactionClient` não expõe índice dinâmico de string.
 */
type DelegateDinamico = Record<
  string,
  ((args: unknown) => PromiseLike<unknown>) | undefined
>;

type DelegatesTx = Record<string, DelegateDinamico | undefined>;

/**
 * Contrato mínimo do cliente usado dentro da transação da extensão. Declarado
 * localmente, sem referência a `AppPrisma`, para quebrar o ciclo de tipo
 * `prismaClient → rlsExtension → prismaClient` (o ciclo gera TS2589
 * "Type instantiation is excessively deep" na definição da extensão).
 */
type ClienteDaExtensao = {
  $transaction<R>(
    fn: (tx: Prisma.TransactionClient) => Promise<R>,
    opts?: { maxWait?: number; timeout?: number },
  ): Promise<R>;
};

/**
 * Limites das transações interativas do Prisma.
 *
 * O default do Prisma é `timeout: 5s` / `maxWait: 2s`. O CI roda Postgres em
 * disco lento (checkpoint de ~100s observado em 2026-11-06) e a transação da
 * importação/write-heavy estourava 5s → P2028 "Transaction already closed" →
 * o lote nunca concluía e o teste morria no timeout do vitest.
 *
 * `maxWait` limita a espera por conexão do pool (o node-postgres espera
 * indefinidamente por uma conexão livre, então sem esse teto um pool saturado
 * trava a requisição para sempre). `timeout` limita a duração da transação.
 */
const RLS_MAX_WAIT_MS = 10_000;
const RLS_TIMEOUT_MS = 30_000;

export type RlsTransactionOptions = {
  /** Espera máxima por uma conexão livre do pool (ms). */
  maxWait?: number;
  /** Duração máxima da transação (ms). */
  timeout?: number;
};

/** Evita reentrar a extensão quando a query já roda no `tx` (loop infinito). */
const insideRlsTx = new AsyncLocalStorage<boolean>();

/**
 * Extensão Prisma que aplica Row Level Security (RLS) automaticamente.
 * Lê o barbershopId do AsyncLocalStorage e executa SET LOCAL na mesma
 * transação da query (connection pool + adapter-pg).
 *
 * - OWNER/EMPLOYEE: UUID da barbearia → RLS filtra por tenant.
 * - Login / público / MASTER_ADMIN / crons (sem barbershopId): '' → policy libera.
 *
 * NÃO usar `query(args)` solto dentro de `$transaction(async tx => …)`:
 * isso roda em outra conexão do pool e o SET LOCAL não vale — login de OWNER
 * vira 401 "Credenciais inválidas" (usuário invisível).
 */
export const rlsExtension = Prisma.defineExtension({
  name: "rls",
  query: {
    $allModels: {
      async $allOperations({
        model,
        operation,
        args,
        query,
      }): Promise<unknown> {
        if (insideRlsTx.getStore()) {
          return query(args);
        }

        const barbershopId = requestContext.getStore()?.barbershopId ?? "";
        // Retorno anotado como `Promise<unknown>` e import com tipo estreito,
        // ambos documentados: derivar o tipo de `query`/`prisma` aqui estoura
        // TS2589 e fecha o ciclo `prismaClient → rlsExtension → prismaClient`.
        const { prisma } = (await import("./prismaClient")) as unknown as {
          prisma: ClienteDaExtensao;
        };

        return insideRlsTx.run(true, () =>
          prisma.$transaction(
            async (tx) => {
              await tx.$executeRaw`
                SELECT set_config('app.current_barbershop_id', ${barbershopId}, TRUE)
              `;
              const key = modelDelegateKey(String(model));
              const delegate = (tx as unknown as DelegatesTx)[key];
              const operacao = delegate?.[operation];
              if (typeof operacao !== "function") {
                return query(args);
              }
              return operacao(args);
            },
            { maxWait: RLS_MAX_WAIT_MS, timeout: RLS_TIMEOUT_MS },
          ),
        );
      },
    },
  },
});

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
  options?: RlsTransactionOptions,
): Promise<T> {
  const barbershopId = requestContext.getStore()?.barbershopId ?? "";
  const { prisma } = await import("./prismaClient");

  return insideRlsTx.run(true, () =>
    prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`
          SELECT set_config('app.current_barbershop_id', ${barbershopId}, TRUE)
        `;
        return fn(tx);
      },
      {
        maxWait: options?.maxWait ?? RLS_MAX_WAIT_MS,
        timeout: options?.timeout ?? RLS_TIMEOUT_MS,
      },
    ),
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
export function aplicarGuardAtomico<T extends object>(cliente: T): T {
  const alvo = cliente as unknown as {
    $transaction: (arg: unknown, opts?: unknown) => Promise<unknown>;
  };
  const original = alvo.$transaction.bind(alvo);

  alvo.$transaction = (arg: unknown, opts?: unknown) => {
    if (typeof arg !== "function") {
      return opts === undefined ? original(arg) : original(arg, opts);
    }
    if (insideRlsTx.getStore()) {
      return original(arg);
    }
    return rlsTransaction(arg as (tx: AppTx) => Promise<unknown>);
  };

  return cliente;
}
