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
type DelegateDinamico = Record<string, ((args: unknown) => PromiseLike<unknown>) | undefined>;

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
    opts?: { maxWait?: number; timeout?: number }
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
export const RLS_MAX_WAIT_MS = 10_000;
export const RLS_TIMEOUT_MS = 30_000;

export type RlsTransactionOptions = {
  isolationLevel?: Prisma.TransactionIsolationLevel;
  /** Espera máxima por uma conexão livre do pool (ms). */
  maxWait?: number;
  /** Duração máxima da transação (ms). */
  timeout?: number;
};

/** Evita reentrar a extensão quando a query já roda no `tx` (loop infinito). */
export const insideRlsTx = new AsyncLocalStorage<boolean>();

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
export const createRlsExtension = (prisma: ClienteDaExtensao) =>
  Prisma.defineExtension({
    name: "rls",
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }): Promise<unknown> {
          if (insideRlsTx.getStore()) {
            return query(args);
          }

          const barbershopId = requestContext.getStore()?.barbershopId ?? "";
          return insideRlsTx.run(true, () =>
            prisma.$transaction(
              async (tx) => {
                await tx.$executeRaw`
                SELECT set_config('app.current_barbershop_id', ${barbershopId}, TRUE),
                 set_config('app.rls_initialized', 'on', TRUE),
                 set_config('app.current_user_id', ${requestContext.getStore()?.userId ?? ""}, TRUE)
              `;
                const key = modelDelegateKey(String(model));
                const delegate = (tx as unknown as DelegatesTx)[key];
                const operacao = delegate?.[operation];
                if (typeof operacao !== "function") {
                  return query(args);
                }
                return operacao(args);
              },
              { maxWait: RLS_MAX_WAIT_MS, timeout: RLS_TIMEOUT_MS }
            )
          );
        },
      },
    },
  });
