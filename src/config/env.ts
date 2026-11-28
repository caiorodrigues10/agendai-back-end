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
  postRender: {
    workers: number;
    timeoutMs: number;
    warm: boolean;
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
  postAi: {
    providerOrder?: string;
    gemini: { apiKey?: string; model: string };
    openai: { apiKey?: string };
    anthropic: { apiKey?: string };
    groq: { apiKey?: string };
    mistral: { apiKey?: string };
    deepseek: { apiKey?: string };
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

const defaultPostRenderWorkers = Math.max(1, Math.min(4, os.cpus().length));

/** Configuração do pool de render usada pelo Design v3 e pelo preview legado. */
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

/** Providers de IA usados pelas sugestões de posts; todos são opcionais. */
export const postAiEnvSchema = z.object({
  AI_PROVIDER_ORDER: optionalStringVar,
  GEMINI_API_KEY: optionalStringVar,
  GEMINI_MODEL: z.preprocess(emptyToUndefined, z.string().default("gemini-2.0-flash")),
  OPENAI_API_KEY: optionalStringVar,
  ANTHROPIC_API_KEY: optionalStringVar,
  GROQ_API_KEY: optionalStringVar,
  MISTRAL_API_KEY: optionalStringVar,
  DEEPSEEK_API_KEY: optionalStringVar,
});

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
  })
  .merge(postRenderEnvSchema)
  .merge(storageEnvSchema)
  .merge(postAiEnvSchema);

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

/** Leitura dinâmica dos providers de IA. */
export function parsePostAiEnv(source: NodeJS.ProcessEnv = process.env) {
  return parseSection(postAiEnvSchema, source);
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
    postAi: {
      providerOrder: data.AI_PROVIDER_ORDER,
      gemini: { apiKey: data.GEMINI_API_KEY, model: data.GEMINI_MODEL },
      openai: { apiKey: data.OPENAI_API_KEY },
      anthropic: { apiKey: data.ANTHROPIC_API_KEY },
      groq: { apiKey: data.GROQ_API_KEY },
      mistral: { apiKey: data.MISTRAL_API_KEY },
      deepseek: { apiKey: data.DEEPSEEK_API_KEY },
    },
  };
}

export const env: Env = parseEnv();
