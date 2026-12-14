import os from "node:os";
import { z } from "zod";
import type { ProcessRole } from "@/shared/config/processRole";

const PROCESS_ROLES = ["api", "worker", "scheduler", "all"] as const;

/**
 * PROCESS_ROLE:
 * - default explícito `all` (mesmo comportamento histórico de processRole.ts,
 *   que faz fallback para `all` quando a env está ausente/inválida);
 * - valor inválido FALHA o boot em NODE_ENV=production (fail fast, mensagem clara);
 * - fora de produção apenas avisa e usa o default (dev/test não quebram).
 */
const DEFAULT_PROCESS_ROLE: ProcessRole = "all";

const NOTIFICATION_V2_MODES = ["disabled", "shadow", "active"] as const;

/**
 * Valores aceitos pela flag `POSTS_ENABLED` (módulo de Posts / Design v3).
 *
 * Semântica IDÊNTICA à flag do front (`VITE_POSTS_ENABLED`): só "true" LIGA
 * o módulo; "false", "0", "1" e a ausência mantêm DESLIGADO. Valor fora da
 * lista faz o boot falhar (mensagem clara), como as demais flags do
 * `envSchema` — typo não vira "módulo silenciosamente desligado".
 */
const POSTS_ENABLED_TRUE_VALUE = "true";
const POSTS_ENABLED_FALSE_VALUES = ["false", "0", "1"] as const;

const MAX_POST_RENDER_WORKERS = 16;
const MIN_POST_RENDER_TIMEOUT_MS = 1_000;
const MAX_POST_RENDER_TIMEOUT_MS = 120_000;

export interface Env {
  nodeEnv: string;
  port: number;
  processRole: ProcessRole;
  dbPoolMax: number;
  dbIdleTimeoutMs: number;
  dbConnectionTimeoutMs: number;
  redisUrl: string | undefined;
  notificationV2Mode: (typeof NOTIFICATION_V2_MODES)[number];
  redisConnectTimeoutMs: number;
  redisCommandTimeoutMs: number;
  redisApiMaxRetriesPerRequest: number;
  shutdownDrainTimeoutMs: number;
  /**
   * Módulo de Posts (Design v3) ligado? Default `false` — desligado, a API
   * responde 404 nas rotas de posts, o cron de auto-post não agenda e a
   * leitura pública de posts/stories volta vazia.
   */
  postsEnabled: boolean;
  /**
   * Imagens de referência do agendamento (mídia de cliente).
   *
   * - `retentionDays`: dias entre a CONCLUSÃO do atendimento e a remoção
   *   definitiva da imagem (LGPD — padrão 90).
   * - `orphanTtlHours`: tempo que uma imagem enviada fica "pendente" antes de
   *   virar órfã e ser limpa (padrão 24 h).
   * - `signedUrlTtlSeconds`: validade da URL assinada de leitura (padrão 300 s).
   */
  referenceImages: {
    retentionDays: number;
    orphanTtlHours: number;
    signedUrlTtlSeconds: number;
  };
  postRender: {
    workers: number;
    timeoutMs: number;
    warm: boolean;
  };
  /**
   * Retenção (dias) das tabelas limpas pelo cron `clean-old-logs`.
   *
   * Os três logs de auditoria (audit/access/error) NÃO estão aqui: a
   * retenção deles é fixa em 6 meses calendáricos (LGPD) e não é
   * configurável.
   *
   * A janela meteorológica tem piso de 366 dias porque três telas leem os
   * últimos 365 dias. As séries horárias de tráfego usam 90 dias; os
   * agregados diários do tráfego mantêm a retenção preexistente de 13 meses.
   */
  logRetentionDays: {
    aiIntentLogs: number;
    emailDeliveryLogs: number;
    notificationProviderEvents: number;
    dailyWeatherLogs: number;
    ownerBotActionLogs: number;
    showcaseEvents: number;
    trafficHourly: number;
    aiConversations: number;
  };
  /**
   * Expressões dos crons que hoje rodam a cada minuto (e acordam o banco/
   * gastam comandos de Redis). Default de cinco minutos em todos.
   */
  cronSchedules: {
    depositExpiration: string;
    ownerBotPush: string;
    lateAppointmentsAlert: string;
    postPublisher: string;
  };
  storage: {
    cloudinary: {
      cloudName?: string;
      apiKey?: string;
      apiSecret?: string;
    };
    gcs: {
      bucketName?: string;
      projectId?: string;
      keyFilePath?: string;
      credentialsJson?: string;
      publicBaseUrl?: string;
    };
  };
}

const emptyToUndefined = (value: unknown): unknown =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

const intVar = (min: number, max: number, defaultValue: number) =>
  z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(min).max(max).default(defaultValue)
  );

const optionalStringVar = z.preprocess(emptyToUndefined, z.string().optional());

/** Valida um campo cron numérico (`*`, lista, intervalo e passo opcional). */
function isValidCronField(field: string, min: number, max: number): boolean {
  return field.split(",").every((part) => {
    const [range, rawStep, ...extra] = part.split("/");
    if (extra.length > 0) return false;
    if (rawStep !== undefined) {
      if (!/^\d+$/.test(rawStep) || Number(rawStep) <= 0) return false;
    }

    if (range === "*") return true;
    if (/^\d+$/.test(range)) {
      const value = Number(range);
      return value >= min && value <= max;
    }
    if (/^\d+-\d+$/.test(range)) {
      const [startRaw, endRaw] = range.split("-");
      const start = Number(startRaw);
      const end = Number(endRaw);
      return start >= min && end <= max && start <= end;
    }
    return false;
  });
}

/**
 * Expressão cron de 5 campos, validada no boot (fail fast): uma env inválida
 * derrubava o `cron.schedule` em runtime e o cron simplesmente não rodava.
 *
 * Só aceita campos numéricos com `*`, `,`, `-` e `/` (ex.: cinco minutos) —
 * nomes de mês/dia da semana (`MON`, `JAN`) não são aceitos de propósito.
 */
function isValidCronSchedule(value: string): boolean {
  const fields = value.trim().split(/\s+/);
  if (fields.length !== 5) return false;
  return (
    isValidCronField(fields[0], 0, 59) &&
    isValidCronField(fields[1], 0, 23) &&
    isValidCronField(fields[2], 1, 31) &&
    isValidCronField(fields[3], 1, 12) &&
    isValidCronField(fields[4], 0, 7)
  );
}

const cronScheduleVar = (defaultValue: string) =>
  z.preprocess(
    emptyToUndefined,
    z
      .string()
      .trim()
      .refine(
        isValidCronSchedule,
        'deve ser uma expressão cron de 5 campos (ex.: "*/5 * * * *")'
      )
      .default(defaultValue)
  );

const defaultPostRenderWorkers = Math.max(1, Math.min(4, os.cpus().length));

/** Configuração do pool de render usada pelo Design v3. */
export const postRenderEnvSchema = z.object({
  POST_RENDER_WORKERS: intVar(1, MAX_POST_RENDER_WORKERS, defaultPostRenderWorkers),
  POST_RENDER_TIMEOUT_MS: intVar(
    MIN_POST_RENDER_TIMEOUT_MS,
    MAX_POST_RENDER_TIMEOUT_MS,
    15_000
  ),
  POST_RENDER_WARM: z.preprocess(
    emptyToUndefined,
    z.enum(["0", "1"]).default("1").transform((value) => value === "1")
  ),
});

/** Credenciais de storage; a ausência é válida porque o provider é lazy. */
export const storageEnvSchema = z.object({
  CLOUDINARY_CLOUD_NAME: optionalStringVar,
  CLOUDINARY_API_KEY: optionalStringVar,
  CLOUDINARY_API_SECRET: optionalStringVar,
  GCS_BUCKET_NAME: optionalStringVar,
  GCS_PROJECT_ID: optionalStringVar,
  GCS_KEY_FILE_PATH: optionalStringVar,
  GCS_CREDENTIALS_JSON: optionalStringVar,
  GCS_PUBLIC_BASE_URL: optionalStringVar,
});

/**
 * Flag do módulo de Posts (Design v3). Parse booleano EXPLÍCITO: só
 * "true" liga; "false"/"0"/"1" e a ausência mantêm o módulo desligado.
 *
 * Aceita os valores com espaços em volta e caixa variation
 * (`" TRUE "` liga) — a env é sempre digitada à mão. Valor fora da lista
 * faz o boot falhar (mensagem clara), como as demais flags do `envSchema`.
 */
export const postsEnabledEnvSchema = z.preprocess(
  (value) => {
    if (typeof value !== "string") return value;
    const normalized = value.trim().toLowerCase();
    return normalized === "" ? undefined : normalized;
  },
  z
    .string()
    .optional()
    .transform((value, ctx) => {
      if (value === undefined) return false;
      if (value === POSTS_ENABLED_TRUE_VALUE) return true;
      if ((POSTS_ENABLED_FALSE_VALUES as readonly string[]).includes(value)) {
        return false;
      }
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `POSTS_ENABLED inválido: "${value}" (use "true" para ligar ou "false" para desligar)`,
      });
      return z.NEVER;
    })
);

const envSchema = z
  .object({
    PORT: intVar(1, 65535, 3333),
    DB_POOL_MAX: intVar(1, 1_000, 10),
    DB_IDLE_TIMEOUT_MS: intVar(1, 600_000, 30_000),
    DB_CONNECTION_TIMEOUT_MS: intVar(1, 600_000, 10_000),
    REDIS_URL: z.preprocess(
      emptyToUndefined,
      z
        .string()
        .regex(/^rediss?:\/\//, "deve iniciar com redis:// ou rediss://")
        .optional()
    ),
    NOTIFICATION_V2_MODE: z.preprocess(
      emptyToUndefined,
      z.enum(NOTIFICATION_V2_MODES).default("disabled")
    ),
    REDIS_CONNECT_TIMEOUT_MS: intVar(100, 120_000, 10_000),
    REDIS_COMMAND_TIMEOUT_MS: intVar(100, 120_000, 2_000),
    REDIS_API_MAX_RETRIES_PER_REQUEST: intVar(0, 10, 1),
    SHUTDOWN_DRAIN_TIMEOUT_MS: intVar(1_000, 25_000, 20_000),
    POSTS_ENABLED: postsEnabledEnvSchema,
    // ─── Imagens de referência (mídia de cliente) ─────────────────────────
    /** Dias entre a conclusão do atendimento e a remoção da imagem. */
    REFERENCE_IMAGES_RETENTION_DAYS: intVar(1, 3650, 90),
    /** Tempo que uma imagem PENDING (órfã) sobrevive antes da limpeza. */
    REFERENCE_IMAGES_ORPHAN_TTL_HOURS: intVar(1, 720, 24),
    /** Validade da URL assinada de leitura. */
    REFERENCE_IMAGES_SIGNED_URL_TTL_SECONDS: intVar(30, 3600, 300),
    // ─── Retenção de logs (cron clean-old-logs) ────────────────────────────
    /** Intenções da IA (`ai_intent_logs.loggedAt`). */
    RETENTION_AI_INTENT_LOGS_DAYS: intVar(1, 3650, 60),
    /** Histórico de e-mails do dono (`email_delivery_logs.createdAt`). */
    RETENTION_EMAIL_DELIVERY_LOGS_DAYS: intVar(1, 3650, 60),
    /** Webhooks de provedor (`notification_provider_events.createdAt`). */
    RETENTION_NOTIFICATION_PROVIDER_EVENTS_DAYS: intVar(1, 3650, 60),
    /**
     * Meteorologia (`daily_weather_logs.date`). Mínimo 366: três telas leem
     * 365 dias (demanda, insights e relatório de atendimento).
     */
    RETENTION_DAILY_WEATHER_LOGS_DAYS: intVar(366, 3650, 366),
    /** Ações do assistente (`owner_bot_action_logs.createdAt`). */
    RETENTION_OWNER_BOT_ACTION_LOGS_DAYS: intVar(1, 3650, 90),
    /** Eventos do showcase (`showcase_events.createdAt`). */
    RETENTION_SHOWCASE_EVENTS_DAYS: intVar(1, 3650, 60),
    /**
     * Séries horárias de tráfego (`*_traffic_hourly.day`). Os agregados
     * diários não entram aqui e mantêm a retenção preexistente de 13 meses.
     */
    RETENTION_TRAFFIC_HOURLY_DAYS: intVar(1, 3650, 90),
    /** Conversas encerradas da IA (`ai_conversations.lastMessageAt`). */
    RETENTION_AI_CONVERSATIONS_DAYS: intVar(1, 3650, 180),
    // ─── Agendas dos crons a cada minuto (economia Neon/Upstash) ───────────
    /** Expiração de sinal de agenda. */
    CRON_DEPOSIT_EXPIRATION_SCHEDULE: cronScheduleVar("*/5 * * * *"),
    /** Briefing/resumo do assistente (após a hora configurada no salão). */
    CRON_OWNER_BOT_PUSH_SCHEDULE: cronScheduleVar("*/5 * * * *"),
    /** Alertas de atraso L1/L2/L3. */
    CRON_LATE_APPOINTMENTS_ALERT_SCHEDULE: cronScheduleVar("*/5 * * * *"),
    /** Publicação de posts agendados + auto-post de abertura. */
    CRON_POST_PUBLISHER_SCHEDULE: cronScheduleVar("*/5 * * * *"),
  })
  .merge(postRenderEnvSchema)
  .merge(storageEnvSchema);

function formatIssues(error: z.ZodError): string[] {
  return error.issues.map(
    (issue) => `${issue.path.join(".") || "ENV"}: ${issue.message}`
  );
}

function parseSection<T>(schema: z.ZodType<T>, source: NodeJS.ProcessEnv): T {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    throw new Error(
      `Configuração inválida de variáveis de ambiente:\n- ${formatIssues(parsed.error).join("\n- ")}`
    );
  }
  return parsed.data;
}

/** Leitura dinâmica do pool (tests e CLIs podem ajustar a env em runtime). */
export function parsePostRenderEnv(source: NodeJS.ProcessEnv = process.env) {
  return parseSection(postRenderEnvSchema, source);
}

/** Leitura dinâmica das credenciais de storage. */
export function parseStorageEnv(source: NodeJS.ProcessEnv = process.env) {
  return parseSection(storageEnvSchema, source);
}

/**
 * Leitura dinâmica da flag `POSTS_ENABLED` (tests e CLIs podem ajustar a env
 * em runtime). Lê só a própria variável — `parseEnv` valida o resto.
 */
export function parsePostsEnabled(source: NodeJS.ProcessEnv = process.env): boolean {
  const parsed = postsEnabledEnvSchema.safeParse(source.POSTS_ENABLED);
  if (!parsed.success) {
    throw new Error(
      `Configuração inválida de variáveis de ambiente:\n- ${formatIssues(parsed.error).join("\n- ")}`
    );
  }
  return parsed.data;
}

/**
 * O módulo de Posts está LIGADO agora?
 *
 * Lê `process.env` a cada chamada (o `env` do boot é congelado): os guards de
 * runtime (rotas, cron, pool de render) precisam enxergar o valor atual —
 * é assim que os testes alternam a flag sem reiniciar o processo.
 *
 * Valor inválido = DESLIGADO (fail-safe: o módulo some, não quebra a API).
 */
export function isPostsEnabled(): boolean {
  try {
    return parsePostsEnabled();
  } catch {
    return false;
  }
}

function resolveProcessRole(
  raw: string | undefined,
  isProduction: boolean,
  issues: string[]
): ProcessRole {
  if (raw === undefined || raw.trim() === "") return DEFAULT_PROCESS_ROLE;
  const normalized = raw.trim().toLowerCase();
  if ((PROCESS_ROLES as readonly string[]).includes(normalized)) {
    return normalized as ProcessRole;
  }
  if (isProduction) {
    issues.push(
      `PROCESS_ROLE="${raw}": use um de ${PROCESS_ROLES.join(", ")}`
    );
    return DEFAULT_PROCESS_ROLE;
  }
  console.warn(
    `[env] PROCESS_ROLE="${raw}" inválido — usando default "${DEFAULT_PROCESS_ROLE}"`
  );
  return DEFAULT_PROCESS_ROLE;
}

export function parseEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const { PROCESS_ROLE: rawProcessRole, ...rest } = source;
  const parsed = envSchema.safeParse(rest);
  const issues: string[] = parsed.success
    ? []
    : formatIssues(parsed.error);

  const processRole = resolveProcessRole(
    rawProcessRole,
    source.NODE_ENV === "production",
    issues
  );

  if (!parsed.success || issues.length > 0) {
    const details = issues.length > 0 ? issues : ["falha ao validar o ambiente"];
    throw new Error(
      `Configuração inválida de variáveis de ambiente:\n- ${details.join("\n- ")}`
    );
  }

  const data = parsed.data;
  return {
    nodeEnv: source.NODE_ENV ?? "development",
    port: data.PORT,
    processRole,
    dbPoolMax: data.DB_POOL_MAX,
    dbIdleTimeoutMs: data.DB_IDLE_TIMEOUT_MS,
    dbConnectionTimeoutMs: data.DB_CONNECTION_TIMEOUT_MS,
    redisUrl: data.REDIS_URL,
    notificationV2Mode: data.NOTIFICATION_V2_MODE,
    redisConnectTimeoutMs: data.REDIS_CONNECT_TIMEOUT_MS,
    redisCommandTimeoutMs: data.REDIS_COMMAND_TIMEOUT_MS,
    redisApiMaxRetriesPerRequest: data.REDIS_API_MAX_RETRIES_PER_REQUEST,
    shutdownDrainTimeoutMs: data.SHUTDOWN_DRAIN_TIMEOUT_MS,
    postsEnabled: data.POSTS_ENABLED,
    referenceImages: {
      retentionDays: data.REFERENCE_IMAGES_RETENTION_DAYS,
      orphanTtlHours: data.REFERENCE_IMAGES_ORPHAN_TTL_HOURS,
      signedUrlTtlSeconds: data.REFERENCE_IMAGES_SIGNED_URL_TTL_SECONDS,
    },
    logRetentionDays: {
      aiIntentLogs: data.RETENTION_AI_INTENT_LOGS_DAYS,
      emailDeliveryLogs: data.RETENTION_EMAIL_DELIVERY_LOGS_DAYS,
      notificationProviderEvents: data.RETENTION_NOTIFICATION_PROVIDER_EVENTS_DAYS,
      dailyWeatherLogs: data.RETENTION_DAILY_WEATHER_LOGS_DAYS,
      ownerBotActionLogs: data.RETENTION_OWNER_BOT_ACTION_LOGS_DAYS,
      showcaseEvents: data.RETENTION_SHOWCASE_EVENTS_DAYS,
      trafficHourly: data.RETENTION_TRAFFIC_HOURLY_DAYS,
      aiConversations: data.RETENTION_AI_CONVERSATIONS_DAYS,
    },
    cronSchedules: {
      depositExpiration: data.CRON_DEPOSIT_EXPIRATION_SCHEDULE,
      ownerBotPush: data.CRON_OWNER_BOT_PUSH_SCHEDULE,
      lateAppointmentsAlert: data.CRON_LATE_APPOINTMENTS_ALERT_SCHEDULE,
      postPublisher: data.CRON_POST_PUBLISHER_SCHEDULE,
    },
    postRender: {
      workers: data.POST_RENDER_WORKERS,
      timeoutMs: data.POST_RENDER_TIMEOUT_MS,
      warm: data.POST_RENDER_WARM,
    },
    storage: {
      cloudinary: {
        cloudName: data.CLOUDINARY_CLOUD_NAME,
        apiKey: data.CLOUDINARY_API_KEY,
        apiSecret: data.CLOUDINARY_API_SECRET,
      },
      gcs: {
        bucketName: data.GCS_BUCKET_NAME,
        projectId: data.GCS_PROJECT_ID,
        keyFilePath: data.GCS_KEY_FILE_PATH,
        credentialsJson: data.GCS_CREDENTIALS_JSON,
        publicBaseUrl: data.GCS_PUBLIC_BASE_URL,
      },
    },
  };
}

export const env: Env = parseEnv();
