import cron from "node-cron";
import { env } from "@/config/env";
import { prisma } from "@/libs/prismaClient";
import { getRedisConnection } from "@/shared/infra/queue/redisConnection";
import { spDateKey, withCronLock } from "@/shared/infra/redis/cronLock";
import { withCronCorrelation } from "@/shared/utils/correlationContext";

const RETENTION_MONTHS = 6;
const BATCH_SIZE = 1000;
const MS_PER_DAY = 86_400_000;

/**
 * Retenção dos logs que só crescem.
 *
 * Dois grupos:
 *  1. **LGPD (fixa, em meses)** — `audit_logs`, `access_logs` e `error_logs`
 *     mantêm os 6 meses de sempre; não são configuráveis e não devem ser
 *     reduzidos.
 *  2. **Retenção em dias (configurável por env)** — as demais tabelas da
 *     allowlist. Os defaults preservam as janelas de leitura conhecidas.
 *
 * Padrão por tabela: allowlist fechada, DELETE em lotes de 1000, lock
 * distribuído (`withCronLock`) e checagem de `ctx.isLockHeld()` entre cada
 * tabela — se o lock for perdido no meio, para em vez de continuar gastando
 * queries sem a exclusão mútua.
 */

/**
 * Coluna de data usada no filtro de cada tabela (citada: sem aspas o Postgres
 * dobra o identificador para minúsculas e a query falha com 42703).
 *
 * `site_traffic_hourly`/`salon_traffic_hourly` usam `day` (coluna `@db.Date`).
 * As duas tabelas têm PK composta iniciada por `day`, portanto já possuem um
 * índice com a coluna do filtro à esquerda.
 */
export const LOG_COLUMNS = {
  audit_logs: '"createdAt"',
  access_logs: '"createdAt"',
  error_logs: '"createdAt"',
  ai_intent_logs: '"loggedAt"',
  email_delivery_logs: '"createdAt"',
  notification_provider_events: '"createdAt"',
  daily_weather_logs: '"createdAt"',
  owner_bot_action_logs: '"createdAt"',
  showcase_events: '"createdAt"',
  site_traffic_hourly: '"day"',
  salon_traffic_hourly: '"day"',
  ai_conversations: '"lastMessageAt"',
} as const satisfies Record<string, string>;

export type CleanupTable = keyof typeof LOG_COLUMNS;

/**
 * Conversas da IA: somente encerradas (`CLOSED`/`EXPIRED`). Uma conversa
 * `TRANSFERRED_TO_HUMAN` continua relevante para a operação e não é removida.
 */
const AI_CONVERSATION_STATUSES = "('CLOSED', 'EXPIRED')";

/** Tabelas com retenção LGPD em meses (fixa — fora do controle por env). */
const MONTH_RETENTION_TABLES = new Set<string>([
  "audit_logs",
  "access_logs",
  "error_logs",
]);

/**
 * Expressão que identifica a LINHA no `DELETE … WHERE <rowKey> IN (SELECT …)`.
 * `id` nas tabelas com PK simples; `ctid` nas séries horárias de tráfego,
 * cuja PK é composta `(day, hour, area/target)` e que não têm coluna `id`.
 * O `ctid` é lido na mesma sentença (mesmo snapshot), então é seguro.
 */
const ROW_KEYS: Partial<Record<CleanupTable, string>> = {
  site_traffic_hourly: "ctid",
  salon_traffic_hourly: "ctid",
};

/** Retenção em dias por tabela, lida da configuração validada no boot. */
const RETENTION_DAYS_READERS: Record<CleanupTable, () => number> = {
  audit_logs: () => 0,
  access_logs: () => 0,
  error_logs: () => 0,
  ai_intent_logs: () => env.logRetentionDays.aiIntentLogs,
  email_delivery_logs: () => env.logRetentionDays.emailDeliveryLogs,
  notification_provider_events: () => env.logRetentionDays.notificationProviderEvents,
  daily_weather_logs: () => env.logRetentionDays.dailyWeatherLogs,
  owner_bot_action_logs: () => env.logRetentionDays.ownerBotActionLogs,
  showcase_events: () => env.logRetentionDays.showcaseEvents,
  site_traffic_hourly: () => env.logRetentionDays.trafficHourly,
  salon_traffic_hourly: () => env.logRetentionDays.trafficHourly,
  ai_conversations: () => env.logRetentionDays.aiConversations,
};

/** Allowlist: só o que está em `LOG_COLUMNS` pode ser apagado por aqui. */
const ALLOWED_TABLES = new Set<string>(Object.keys(LOG_COLUMNS));

/**
 * Ordem de execução dentro do lock. Auditoria primeiro (a que mais pesa em
 * disco) e as tabelas novas depois; `ai_conversations` é a última porque o
 * filtro de status apaga em cascata as `ai_messages`.
 */
export const CLEANUP_ORDER: CleanupTable[] = [
  "audit_logs",
  "access_logs",
  "error_logs",
  "ai_intent_logs",
  "email_delivery_logs",
  "notification_provider_events",
  "daily_weather_logs",
  "owner_bot_action_logs",
  "showcase_events",
  "site_traffic_hourly",
  "salon_traffic_hourly",
  "ai_conversations",
];

export type RetentionCutoff = Date | string;

/**
 * Corte de uma tabela: 6 meses para os logs LGPD (comportamento histórico,
 * calculado com `setMonth`) e N dias para as demais.
 *
 * Para a coluna `day` (`@db.Date`) o corte é uma data civil `YYYY-MM-DD`, sem
 * dependência do timezone da sessão do Postgres.
 */
export function retentionCutoff(tableName: CleanupTable): RetentionCutoff {
  if (!ALLOWED_TABLES.has(tableName)) {
    throw new Error(`Tabela não permitida: ${tableName}`);
  }
  if (MONTH_RETENTION_TABLES.has(tableName)) {
    const cutoff = new Date();
    cutoff.setMonth(cutoff.getMonth() - RETENTION_MONTHS);
    return cutoff;
  }

  const days = RETENTION_DAYS_READERS[tableName]();
  const cutoff = new Date(Date.now() - days * MS_PER_DAY);
  if (LOG_COLUMNS[tableName] === '"day"') {
    return cutoff.toISOString().slice(0, 10);
  }
  return cutoff;
}

export function buildCleanTableSql(tableName: CleanupTable): string {
  const column = LOG_COLUMNS[tableName];
  const rowKey = ROW_KEYS[tableName] ?? "id";
  const datePredicate =
    tableName === "ai_conversations"
      ? `status IN ${AI_CONVERSATION_STATUSES} AND ${column} < $1`
      : `${column} < $1`;

  return `DELETE FROM ${tableName} WHERE ${rowKey} IN (SELECT ${rowKey} FROM ${tableName} WHERE ${datePredicate} LIMIT ${BATCH_SIZE})`;
}

export async function cleanTable(tableName: string): Promise<number> {
  if (!ALLOWED_TABLES.has(tableName)) {
    throw new Error(`Tabela não permitida: ${tableName}`);
  }
  const table = tableName as CleanupTable;
  const cutoff = retentionCutoff(table);

  let totalDeleted = 0;
  let deleted = BATCH_SIZE;

  while (deleted === BATCH_SIZE) {
    const result = await prisma.$executeRawUnsafe(buildCleanTableSql(table), cutoff);
    deleted = Number(result);
    totalDeleted += deleted;
  }

  return totalDeleted;
}

type CleanOldLogsLog = {
  info: (msg: any) => void;
  error: (err: any, msg: string) => void;
  warn?: (msg: any) => void;
};

export function scheduleCleanOldLogs(log?: CleanOldLogsLog) {
  cron.schedule(
    "0 3 * * *",
    withCronCorrelation("clean-old-logs", async () => {
      try {
        const scheduledKey = spDateKey();
        await withCronLock(
          getRedisConnection(),
          { jobName: "clean-old-logs", scheduledKey },
          async (ctx) => {
            const sink = log ?? console;
            const removed: Record<string, number> = {};

            for (const table of CLEANUP_ORDER) {
              if (!ctx.isLockHeld()) {
                sink.warn?.("[CleanOldLogs] Lock de cron perdido — limpeza interrompida");
                return;
              }
              removed[table] = await cleanTable(table);
            }

            if (!ctx.isLockHeld()) {
              sink.warn?.("[CleanOldLogs] Lock de cron perdido — limpeza interrompida");
              return;
            }
            const notificationPayloads = await prisma.notificationOutbox.deleteMany({
              where: { purgeAfter: { lte: new Date() } },
            });

            const total = Object.values(removed).reduce((sum, count) => sum + count, 0);
            if (total > 0) {
              sink.info(
                `[CleanOldLogs] Removed ${total} old log records (${Object.entries(removed)
                  .filter(([, count]) => count > 0)
                  .map(([table, count]) => `${table}=${count}`)
                  .join(", ")})`
              );
            }
            if (notificationPayloads.count > 0) {
              sink.info(
                `[CleanOldLogs] Removed ${notificationPayloads.count} expired encrypted notification payloads`
              );
            }
          }
        );
      } catch (err) {
        (log ?? console).error(err, "[CleanOldLogs] Failed to clean old logs");
      }
    }),
    { timezone: "America/Sao_Paulo" }
  );
  (log ?? console).info("[CleanOldLogs] Cron de limpeza de logs (LGPD) agendado");
}
