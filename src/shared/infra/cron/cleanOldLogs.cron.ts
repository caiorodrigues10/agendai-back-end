import cron from "node-cron";
import { env } from "@/config/env";
import { prisma } from "@/libs/prismaClient";
import { getRedisConnection } from "@/shared/infra/queue/redisConnection";
import {
  spDateKey,
  withCronLock,
  type CronLockContext,
} from "@/shared/infra/redis/cronLock";
import { withCronCorrelation } from "@/shared/utils/correlationContext";

const RETENTION_MONTHS = 6;
const BATCH_SIZE = 1000;
const MS_PER_DAY = 86_400_000;
const SAO_PAULO_TZ = "America/Sao_Paulo";

/**
 * Retenção dos logs que só crescem.
 *
 * Dois grupos:
 *  1. **LGPD (fixa, em meses)** — `audit_logs`, `access_logs` e `error_logs`
 *     mantêm os 6 meses calendáricos de sempre; não são configuráveis e não
 *     devem ser reduzidos.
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
  daily_weather_logs: '"date"',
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
const MONTH_RETENTION_TABLES = new Set<CleanupTable>([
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

/** Allowlist: só o que está em `LOG_COLUMNS` pode ser apagado por aqui. */
const ALLOWED_TABLES = new Set<CleanupTable>(Object.keys(LOG_COLUMNS) as CleanupTable[]);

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

/** Dias configuráveis; `null` significa retenção fixa em meses calendáricos. */
export function retentionDaysFor(tableName: CleanupTable): number | null {
  switch (tableName) {
    case "audit_logs":
    case "access_logs":
    case "error_logs":
      return null;
    case "ai_intent_logs":
      return env.logRetentionDays.aiIntentLogs;
    case "email_delivery_logs":
      return env.logRetentionDays.emailDeliveryLogs;
    case "notification_provider_events":
      return env.logRetentionDays.notificationProviderEvents;
    case "daily_weather_logs":
      return env.logRetentionDays.dailyWeatherLogs;
    case "owner_bot_action_logs":
      return env.logRetentionDays.ownerBotActionLogs;
    case "showcase_events":
      return env.logRetentionDays.showcaseEvents;
    case "site_traffic_hourly":
    case "salon_traffic_hourly":
      return env.logRetentionDays.trafficHourly;
    case "ai_conversations":
      return env.logRetentionDays.aiConversations;
  }
}

/** Subtrai meses calendáricos, preservando a hora e clampando o último dia. */
function subtractCalendarMonths(now: Date, months: number): Date {
  const targetMonth = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - months, 1),
  );
  const lastDay = new Date(
    Date.UTC(targetMonth.getUTCFullYear(), targetMonth.getUTCMonth() + 1, 0),
  ).getUTCDate();

  return new Date(
    Date.UTC(
      targetMonth.getUTCFullYear(),
      targetMonth.getUTCMonth(),
      Math.min(now.getUTCDate(), lastDay),
      now.getUTCHours(),
      now.getUTCMinutes(),
      now.getUTCSeconds(),
      now.getUTCMilliseconds(),
    ),
  );
}

/** Chave civil YYYY-MM-DD no fuso usado pelas séries de tráfego. */
function saoPauloDayKey(now: Date): string {
  const parts: Record<string, string> = {};
  for (const part of new Intl.DateTimeFormat("en-CA", {
    timeZone: SAO_PAULO_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now)) {
    if (part.type !== "literal") parts[part.type] = part.value;
  }
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** Corte civil de uma coluna `@db.Date`, sem dependência do timezone do banco. */
function civilDateCutoff(now: Date, days: number): string {
  const today = saoPauloDayKey(now);
  const [year, month, day] = today.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day - days)).toISOString().slice(0, 10);
}

/**
 * Corte de uma tabela: 6 meses calendáricos para os logs LGPD e N dias para
 * as demais. Para colunas civis (`day`/`date`, `@db.Date`), o corte é uma
 * data `YYYY-MM-DD`, sem dependência do timezone da sessão do Postgres.
 */
export function retentionCutoff(
  tableName: CleanupTable,
  now: Date = new Date(),
): RetentionCutoff {
  if (!ALLOWED_TABLES.has(tableName)) {
    throw new Error(`Tabela não permitida: ${tableName}`);
  }
  if (MONTH_RETENTION_TABLES.has(tableName)) {
    return subtractCalendarMonths(now, RETENTION_MONTHS);
  }

  const days = retentionDaysFor(tableName);
  if (days === null) {
    throw new Error(`Tabela sem retenção em dias: ${tableName}`);
  }
  if (LOG_COLUMNS[tableName] === '"day"' || LOG_COLUMNS[tableName] === '"date"') {
    return civilDateCutoff(now, days);
  }
  return new Date(now.getTime() - days * MS_PER_DAY);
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

export async function cleanTable(
  tableName: string,
  now: Date = new Date(),
): Promise<number> {
  if (!ALLOWED_TABLES.has(tableName as CleanupTable)) {
    throw new Error(`Tabela não permitida: ${tableName}`);
  }
  const table = tableName as CleanupTable;
  const cutoff = retentionCutoff(table, now);

  let totalDeleted = 0;
  let deleted = BATCH_SIZE;

  while (deleted === BATCH_SIZE) {
    const result = await prisma.$executeRawUnsafe(buildCleanTableSql(table), cutoff);
    deleted = Number(result);
    totalDeleted += deleted;
  }

  return totalDeleted;
}

export interface CleanOldLogsResult {
  removed: Record<string, number>;
  notificationPayloads: number;
  lockLost: boolean;
}

/** Executa a limpeza sob um lock já adquirido. */
export async function runCleanOldLogs(
  ctx: CronLockContext,
  now: Date = new Date(),
): Promise<CleanOldLogsResult> {
  const removed: Record<string, number> = {};

  for (const table of CLEANUP_ORDER) {
    if (!ctx.isLockHeld()) {
      return { removed, notificationPayloads: 0, lockLost: true };
    }
    removed[table] = await cleanTable(table, now);
  }

  if (!ctx.isLockHeld()) {
    return { removed, notificationPayloads: 0, lockLost: true };
  }

  const notificationPayloads = await prisma.notificationOutbox.deleteMany({
    where: { purgeAfter: { lte: now } },
  });

  return {
    removed,
    notificationPayloads: notificationPayloads.count,
    lockLost: false,
  };
}

type CleanOldLogsLog = {
  info: (msg: unknown) => void;
  error: (err: unknown, msg: string) => void;
  warn?: (msg: unknown) => void;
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
            const result = await runCleanOldLogs(ctx);

            if (result.lockLost) {
              sink.warn?.("[CleanOldLogs] Lock de cron perdido — limpeza interrompida");
              return;
            }

            const total = Object.values(result.removed).reduce(
              (sum, count) => sum + count,
              0,
            );
            if (total > 0) {
              sink.info(
                `[CleanOldLogs] Removed ${total} old log records (${Object.entries(
                  result.removed,
                )
                  .filter(([, count]) => count > 0)
                  .map(([table, count]) => `${table}=${count}`)
                  .join(", ")})`,
              );
            }
            if (result.notificationPayloads > 0) {
              sink.info(
                `[CleanOldLogs] Removed ${result.notificationPayloads} expired encrypted notification payloads`,
              );
            }
          },
        );
      } catch (err) {
        (log ?? console).error(err, "[CleanOldLogs] Failed to clean old logs");
      }
    }),
    { timezone: SAO_PAULO_TZ },
  );
  (log ?? console).info("[CleanOldLogs] Cron de limpeza de logs (LGPD) agendado");
}
