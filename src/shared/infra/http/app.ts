import fastify, { FastifyError, FastifyReply, FastifyRequest } from "fastify";
import cookie from "@fastify/cookie";
import helmet, { type FastifyHelmetOptions } from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import { registerFileProcessingLimit } from "../fileProcessing";
import multipart from "@fastify/multipart";
import websocket from "@fastify/websocket";
import { registerRoutes } from "./routes";
import { apiRoutes } from "./routes/api";
import { shareRoutes } from "@/modules/barbershops/routes/share.routes";
import { shareEnvProductionWarnings } from "@/modules/barbershops/useCases/share/shareUrls";
import { realtimeHub } from "@/shared/services/realtimeService";
import { warmupApiRedis } from "@/shared/infra/queue/redisConnection";
import { healthRoutes } from "./health";
import { correlationIdMiddleware } from "./middlewares/correlationId";
import { resolveCorrelationId } from "@/shared/utils/correlationContext";
import { setupSwagger } from "@/config/swagger";
import { prisma } from "@/libs/prismaClient";
import { AppError } from "@/shared/errors/AppError";
import { RedisRateLimitStore } from "./redisRateLimitStore";
import { MAX_UPLOAD_SIZE_BYTES } from "@/shared/config/upload";
import { globalRateLimitKey, globalRateLimitMax, globalRateLimitWindowMs } from "./authRateLimit";
import { buildSafeAuditDetails, sanitizeSensitiveText } from "@/shared/utils/securitySanitization";
import { formatZodIssues, isZodError } from "@/shared/utils/zodValidation";
import { isPrismaInvalidUuidError } from "@/shared/utils/prismaErrors";
import { getModuleLogger } from "@/shared/utils/logger";
import { trafficBeaconRoutes } from "@/modules/traffic/routes/trafficBeacon.routes";
import { trafficRequestSerializer } from "./trafficRequestLogger";

const logger = getModuleLogger("http-app");

const RATE_LIMIT_ALLOWED_PATHS = new Set([
  "/api/ws",
  // Beacon anônimo: rate limit próprio por IP no handler (descarte silencioso).
  "/api/ping",
  "/health",
  "/live",
  "/ready",
  "/internal/health",
]);

/**
 * Avisos de configuração insegura de TRUST_PROXY (somente produção).
 * Só orienta o operador — nunca altera a resolução do trustProxy.
 */
export function trustProxyProductionWarnings(raw: string | undefined): string[] {
  if (process.env.NODE_ENV !== "production") return [];
  if (!raw) {
    return [
      "TRUST_PROXY ausente em produção: atrás de load balancer a API enxerga o IP do proxy, então rate limit, brute force e audit logs compartilham a cota de todos os clientes. Configure o número de hops (ex.: TRUST_PROXY=1).",
    ];
  }
  if (raw.trim().toLowerCase() === "true") {
    return [
      "TRUST_PROXY=true em produção: confia em qualquer X-Forwarded-For e permite forjar o IP no rate limit e na auditoria. Use o número de hops (ex.: TRUST_PROXY=1) ou os CIDRs do proxy.",
    ];
  }
  return [];
}

export function resolveTrustProxy(): boolean | number | string {
  const raw = process.env.TRUST_PROXY?.trim();

  for (const warning of trustProxyProductionWarnings(raw)) logger.warn(warning);

  if (!raw) return false;

  const normalized = raw.toLowerCase();
  if (normalized === "true") return true;
  if (normalized === "false" || normalized === "0") return false;
  if (/^\d+$/.test(raw)) return Math.max(1, Number.parseInt(raw, 10));
  if (/^[0-9a-fA-F:./,\s]+$/.test(raw)) return raw;

  logger.warn({ value: raw }, "TRUST_PROXY inválido — trustProxy desativado");
  return false;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHOP_PATH_RE = /\/barbershops?\/([0-9a-f-]{36})/i;

/**
 * Salão para a linha global de auditoria: uuid em `/barbershops/:id` na URL,
 * senão `barbershopId` do body (quando é uuid), senão o salão do usuário
 * logado no token. Null em ações globais (planos, admin sem salão etc.).
 */
function shopIdFromRequest(request: FastifyRequest): string | null {
  const fromUrl = request.url.match(SHOP_PATH_RE)?.[1];
  if (fromUrl && UUID_RE.test(fromUrl)) return fromUrl;

  const body = request.body as { barbershopId?: unknown } | undefined;
  if (body && typeof body.barbershopId === "string" && UUID_RE.test(body.barbershopId)) {
    return body.barbershopId;
  }
  return request.user?.barbershopId ?? null;
}

export async function buildApp() {
  // Avisos de configuração da página de compartilhamento (somente produção):
  // sem PUBLIC_APP_URL/PUBLIC_API_URL o /s/salon/:id cai em URL errada atrás
  // de proxy. Apenas orienta — a resolução segue as regras de shareUrls.ts.
  for (const warning of shareEnvProductionWarnings()) logger.warn(warning);

  const trustProxy = resolveTrustProxy();
  const app = fastify({
    // Silencia logs nos testes de inject (NODE_ENV=test). Fora disso, o nível
    // segue o LOG_LEVEL já documentado no .env.example (default: info).
    logger:
      process.env.NODE_ENV !== "test"
        ? {
            level: process.env.LOG_LEVEL || "info",
            // The beacon must not expose request metadata in Fastify logs.
            serializers: { req: trafficRequestSerializer },
          }
        : false,
    // Fastify 5 removeu `number` do tipo de trustProxy e passou a ignorar
    // (fail-closed) valores numéricos. Convertemos a contagem de saltos para a
    // forma função equivalente: confia nos N saltos da cadeia (hop 0 = peer
    // imediato), preservando o comportamento do Fastify 4.
    trustProxy:
      typeof trustProxy === "number"
        ? (_address: string, hop: number) => hop < trustProxy
        : trustProxy,
    // reqId == correlationId: os logs nativos do Fastify ("incoming
    // request", "request completed") saem já correlacionados (B21).
    requestIdHeader: false,
    genReqId: (req) => resolveCorrelationId(req.headers["x-correlation-id"]),
  });

  // Fastify snapshots context.errorHandler when routes are registered.
  app.setErrorHandler(handleAppError);

  await app.register(cookie);

  // CORS: registrado em routes/api.ts (escopo /api). Páginas fora do prefixo
  // (/health, /s/salon/:id, swagger) não precisam de cabeçalhos CORS.

  // Global correlation ID middleware
  app.addHook("onRequest", correlationIdMiddleware);

  // Health check routes (registered before auth-protected routes)
  await app.register(healthRoutes);

  // Headers de segurança via Helmet
  const isProd = process.env.NODE_ENV === "production";
  const helmetOptions: FastifyHelmetOptions & { permissionsPolicy: Record<string, string[]> } = {
    contentSecurityPolicy: isProd
      ? {
          directives: {
            defaultSrc: ["'self'"],
            // S6: script-src sem 'unsafe-inline' — o backend serve só JSON (o HTML
            // do front é estático na Render e não passa por aqui); nenhum script
            // inline precisa da permissão. Se um dia o backend servir páginas com
            // scripts inline, usar nonce/hash em vez de reabrir unsafe-inline.
            scriptSrc: ["'self'", "https://www.google.com", "https://www.gstatic.com"],
            styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
            fontSrc: ["'self'", "https://fonts.gstatic.com"],
            imgSrc: ["'self'", "data:", "https:", "blob:"],
            connectSrc: ["'self'", "https://www.google.com"],
            frameSrc: ["https://www.google.com"],
            objectSrc: ["'none'"],
            baseUri: ["'self'"],
            formAction: ["'self'"],
            upgradeInsecureRequests: [],
          },
        }
      : false,
    hsts: isProd ? { maxAge: 31536000, includeSubDomains: true, preload: true } : false,
    referrerPolicy: { policy: "strict-origin-when-cross-origin" },
    crossOriginEmbedderPolicy: false,
    crossOriginOpenerPolicy: { policy: "same-origin" },
    crossOriginResourcePolicy: { policy: "cross-origin" },
    permissionsPolicy: {
      camera: [],
      microphone: [],
      geolocation: [],
      payment: ["'self'"],
    },
  };
  await app.register(helmet, helmetOptions);

  // Rate-limit global — Redis store em produção, in-memory em testes
  const rateLimitWindowMs = globalRateLimitWindowMs();
  const rateLimitConfig: Record<string, unknown> = {
    global: true,
    max: globalRateLimitMax(),
    timeWindow: rateLimitWindowMs,
    keyGenerator: globalRateLimitKey,
    allowList: (req: { url?: string }) =>
      RATE_LIMIT_ALLOWED_PATHS.has((req.url ?? "").split("?")[0]),
    errorResponseBuilder: (_req: unknown, context: { ttl?: number }) => {
      const retryAfter =
        typeof context?.ttl === "number" && context.ttl > 0 ? Math.ceil(context.ttl / 1000) : null;
      return {
        statusCode: 429,
        success: false,
        message: retryAfter
          ? `Muitas requisições. Tente novamente em ${retryAfter} segundos.`
          : "Muitas requisições. Tente novamente em alguns instantes.",
        retryAfter,
      };
    },
  };
  if (!process.env.VITEST) {
    rateLimitConfig.store = RedisRateLimitStore.withDefaults({
      onFailure: "reject",
    });
  }
  await app.register(rateLimit, rateLimitConfig);

  // Suporte a upload multipart/form-data
  await app.register(multipart, {
    limits: {
      // Teto de memória por arquivo (rotas sobrescrevem por chamada: vídeo 25 MB)
      fileSize: MAX_UPLOAD_SIZE_BYTES,
      files: 1,
      fields: 5,
    },
  });

  // Swagger (documentação automática da API)
  await setupSwagger(app);

  await app.register(websocket, {
    options: { maxPayload: 16 * 1024 },
  });

  // Rotas
  await registerRoutes(app);
  // Páginas públicas fora do prefixo /api (o crawler lê HTML): /s/salon/:id
  await app.register(shareRoutes);
  registerFileProcessingLimit(app);
  await app.register(apiRoutes, { prefix: "/api" });
  // Beacon fora do child scope de CORS: uma origem não permitida deve ser
  // descartada silenciosamente pela própria rota (204), nunca virar 403/500.
  // O prefixo continua /api/ping e text/plain é uma simple request (sem preflight).
  await app.register(trafficBeaconRoutes, { prefix: "/api" });

  if (!process.env.VITEST) {
    await realtimeHub.start();
    app.addHook("onClose", async () => {
      await realtimeHub.stop();
    });
  }

  // Hook de auditoria global para mutações autenticadas.
  // Usa "onResponse" (roda DEPOIS do handler) para garantir que
  // request.user já foi populado pelo middleware authenticate.
  // Em "preHandler" global, request.user é undefined porque os
  // middlewares de roda (authenticate) ainda não rodaram.
  app.addHook("onResponse", async (request, reply) => {
    if (!["POST", "PUT", "PATCH", "DELETE"].includes(request.method) || !request.user) return;
    if (request.url.includes("/api/admin/audit-logs")) return;
    if (reply.statusCode >= 400) return;

    try {
      await prisma.auditLog.create({
        data: {
          userId: request.user!.id,
          // As colunas do audit_log são VarChar(100)/(50): caminhos longos
          // (rotas com vários uuids) estourariam o limite e a auditoria
          // seria perdida silenciosamente.
          action: `${request.method} ${request.url.split("?")[0]}`.slice(0, 100),
          resource: (request.url.split("/")[2] || "API").slice(0, 100),
          resourceId: (request.params as { id?: unknown })?.id
            ? String((request.params as { id: string }).id).slice(0, 100)
            : null,
          details: buildSafeAuditDetails(request.body),
          ipAddress: request.ip?.slice(0, 50),
          barbershopId: shopIdFromRequest(request),
        },
      });
    } catch (err) {
      request.log.error(err, "Failed to create audit log");
    }
  });

  // Aquece a conexão Redis de operações de request ANTES de aceitar tráfego.
  // O cliente nasce lazy e com enableOfflineQueue:false: o 1º comando emitido
  // durante o handshake é rejeitado ("Stream isn't writeable") e, com o
  // fail-closed do lockout (B4), viraria 423 no primeiro login de cada boot.
  app.addHook("onReady", async () => {
    const ok = await warmupApiRedis();
    if (!ok && !process.env.VITEST) {
      app.log.warn(
        "Redis api não ficou pronto no boot — auth permanece fail-closed até reconectar"
      );
    }
  });

  return app;
}

async function handleAppError(error: FastifyError, request: FastifyRequest, reply: FastifyReply) {
  try {
    const isZod = isZodError(error);
    const isInvalidUuid =
      isPrismaInvalidUuidError(error) ||
      isPrismaInvalidUuidError((error as { cause?: unknown }).cause);
    const statusCode =
      isZod || isInvalidUuid
        ? 400
        : (error.statusCode ?? (error instanceof AppError ? error.statusCode : 500));

    // Log to error_logs table (async, non-blocking). Never let logging fail the client response.
    try {
      void prisma.errorLog
        ?.create?.({
          data: {
            userId: request.user?.id ?? null,
            statusCode,
            code: (error as { code?: string }).code ?? null,
            message:
              sanitizeSensitiveText(error.message ?? "Unknown error", 2000) ?? "Unknown error",
            stack: sanitizeSensitiveText(error.stack, 5000),
            path: request.url.split("?")[0],
            method: request.method,
            ipAddress: request.ip ?? null,
          },
        })
        ?.catch?.(() => {});
    } catch {
      // ignore persistence failures
    }

    if (isZod) {
      reply.status(400).send({
        success: false,
        message: "Dados inválidos",
        errors: formatZodIssues(error),
        correlationId: request.correlationId,
      });
      return;
    }

    if (isInvalidUuid) {
      reply.status(400).send({
        success: false,
        message: "Identificador inválido",
        correlationId: request.correlationId,
      });
      return;
    }

    // Erros de validação de schema do Fastify (FST_ERR_VALIDATION) — erro do cliente, nunca 500
    const fastifyValidation = (
      error as {
        validation?: Array<{
          instancePath?: string;
          message?: string;
          params?: Record<string, unknown>;
        }>;
      }
    ).validation;
    if (Array.isArray(fastifyValidation)) {
      reply.status(400).send({
        success: false,
        message: "Dados inválidos",
        errors: fastifyValidation.map((issue) => {
          const missing = issue.params?.missingProperty;
          const field =
            issue.instancePath?.replace(/^\//, "") ||
            (typeof missing === "string" ? missing : "body");
          return { field, message: issue.message ?? "Valor inválido" };
        }),
        correlationId: request.correlationId,
      });
      return;
    }

    // Outros erros 4xx do Fastify (content-type inválido, body vazio, URL malformada…)
    const fastifyCode = (error as { code?: string }).code;
    if (
      typeof fastifyCode === "string" &&
      fastifyCode.startsWith("FST_") &&
      typeof error.statusCode === "number" &&
      error.statusCode >= 400 &&
      error.statusCode < 500
    ) {
      reply.status(error.statusCode).send({
        success: false,
        message: "Requisição inválida",
        correlationId: request.correlationId,
      });
      return;
    }

    if (error instanceof AppError) {
      let extras: Record<string, unknown> | null = null;
      try {
        const parsed = JSON.parse(error.message);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          extras = parsed as Record<string, unknown>;
        }
      } catch {
        // message é uma string comum — segue o fluxo padrão
      }

      reply.status(error.statusCode).send({
        success: false,
        ...(extras ?? {}),
        ...(error.code ? { code: error.code } : {}),
        message: extras && typeof extras.message === "string" ? extras.message : error.message,
        errors: error.errors,
        correlationId: request.correlationId,
      });
      return;
    }
    // Rate limit errors do @fastify/rate-limit
    if (error.statusCode === 429) {
      const limitError = error as FastifyError & {
        retryAfter?: unknown;
        headers?: Record<string, unknown>;
      };
      const retryAfter = limitError.retryAfter ?? limitError.headers?.["retry-after"];
      const retrySeconds = retryAfter != null ? Math.ceil(Number(retryAfter)) : null;
      reply.status(429).send({
        success: false,
        message:
          Number.isFinite(retrySeconds) && retrySeconds
            ? `Muitas requisições. Tente novamente em ${retrySeconds} segundos.`
            : "Muitas requisições. Tente novamente em alguns instantes.",
        retryAfter: Number.isFinite(retrySeconds) && retrySeconds ? retrySeconds : null,
        correlationId: request.correlationId,
      });
      return;
    }
    request.log?.error?.(error);
    reply.status(500).send({
      success: false,
      message: "Erro interno do servidor",
      correlationId: request.correlationId,
    });
  } catch {
    if (!reply.sent) {
      reply.status(500).send({
        success: false,
        message: "Erro interno do servidor",
        correlationId: request.correlationId,
      });
    }
  }
}
