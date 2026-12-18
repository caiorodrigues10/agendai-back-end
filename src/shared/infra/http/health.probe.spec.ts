/// <reference types="vitest/globals" />
import fastify, { FastifyInstance } from "fastify";

vi.mock("@/libs/prismaClient", () => ({
  prisma: { $queryRaw: vi.fn() },
}));

vi.mock("@/shared/infra/queue/redisConnection", () => ({
  getRedisConnection: vi.fn(),
}));

type PrismaMock = { $queryRaw: ReturnType<typeof vi.fn> };

function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe("health probes", () => {
  let app: FastifyInstance;
  let prismaMock: PrismaMock;
  let redisMock: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.resetModules();
    prismaMock = (await import("@/libs/prismaClient"))
      .prisma as unknown as PrismaMock;
    prismaMock.$queryRaw.mockResolvedValue([]);
    redisMock = (await import("@/shared/infra/queue/redisConnection"))
      .getRedisConnection as unknown as ReturnType<typeof vi.fn>;
    redisMock.mockReturnValue({
      ping: vi.fn().mockResolvedValue("PONG"),
    });
    delete process.env.INTERNAL_HEALTH_TOKEN;

    const { healthRoutes } = await import("./health");
    app = fastify({ logger: false });
    await app.register(healthRoutes);
    await app.ready();
    await flush();
  });

  afterEach(async () => {
    await app?.close();
    delete process.env.INTERNAL_HEALTH_TOKEN;
  });

  it("GET /live responde 200 sem consultar dependências", async () => {
    const prismaCalls = prismaMock.$queryRaw.mock.calls.length;
    const redisCalls = redisMock.mock.calls.length;

    const response = await app.inject({ method: "GET", url: "/live" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      status: "live",
      timestamp: expect.any(String),
    });
    expect(prismaMock.$queryRaw.mock.calls.length).toBe(prismaCalls);
    expect(redisMock.mock.calls.length).toBe(redisCalls);
  });

  it("GET /ready devolve 200 com Postgres + Redis e cacheia o resultado", async () => {
    const first = await app.inject({ method: "GET", url: "/ready" });

    expect(first.statusCode).toBe(200);
    const body = first.json() as {
      status: string;
      checks: {
        postgres: { status: string; latencyMs: number };
        redis: { status: string; latencyMs: number };
      };
    };
    expect(body.status).toBe("ready");
    expect(body.checks.postgres.status).toBe("ok");
    expect(body.checks.redis.status).toBe("ok");
    expect(body).not.toHaveProperty("checks.migrations");

    const callsAfterFirst = prismaMock.$queryRaw.mock.calls.length;
    const second = await app.inject({ method: "GET", url: "/ready" });

    expect(second.statusCode).toBe(200);
    expect(prismaMock.$queryRaw.mock.calls.length).toBe(callsAfterFirst);
  });

  it("GET /ready devolve 503 quando o Postgres falha", async () => {
    prismaMock.$queryRaw.mockRejectedValue(new Error("connection refused"));

    const response = await app.inject({ method: "GET", url: "/ready" });

    expect(response.statusCode).toBe(503);
    const body = response.json() as {
      status: string;
      checks: { postgres: { status: string; error?: string } };
    };
    expect(body.status).toBe("not_ready");
    expect(body.checks.postgres.status).toBe("error");
    expect(body.checks.postgres.error).toBeUndefined();
    const alias = await app.inject({ method: "GET", url: "/api/health" });
    expect(alias.statusCode).toBe(503);
    expect(alias.json()).toEqual(body);
    expect(alias.body).not.toContain("connection refused");
  });

  it("compartilha uma única consulta entre probes simultâneos", async () => {
    const base = prismaMock.$queryRaw.mock.calls.length;
    const responses = await Promise.all(["/ready", "/api/health", "/ready"].map(url =>
      app.inject({ method: "GET", url })
    ));
    expect(responses.map(res => res.statusCode)).toEqual([200, 200, 200]);
    expect(prismaMock.$queryRaw.mock.calls.length - base).toBe(1);
  });

  it("GET /ready aplica deadline por checagem", async () => {
    prismaMock.$queryRaw.mockImplementation(() => new Promise(() => undefined));

    const response = await app.inject({ method: "GET", url: "/ready" });

    expect(response.statusCode).toBe(503);
    const body = response.json() as {
      checks: { postgres: { status: string; error?: string } };
    };
    expect(body.checks.postgres.status).toBe("error");
    expect(body.checks.postgres.error).toBeUndefined();
    expect(response.json().checks.postgres.latencyMs).toBeGreaterThanOrEqual(2990);
  });

  it("GET /health mantém o contrato legado sem expor papel/uptime", async () => {
    const base = prismaMock.$queryRaw.mock.calls.length;

    const response = await app.inject({ method: "GET", url: "/health" });

    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      status: string;
      checks: Record<string, unknown>;
    };
    expect(["ok", "degraded"]).toContain(body.status);
    expect(body.checks.postgres).toBeDefined();
    expect(body.checks.db).toBe(body.checks.postgres);
    expect(body.checks.redis).toBeDefined();
    const migrations = body.checks.migrations as {
      status: string;
      pending: number;
    };
    expect(["ok", "pending", "error"]).toContain(migrations.status);
    expect(typeof migrations.pending).toBe("number");
    expect(["healthy", "degraded"]).toContain(
      (body.checks.storage as { status: string }).status,
    );
    expect(body).not.toHaveProperty("role");
    expect(body).not.toHaveProperty("uptime");

    expect(prismaMock.$queryRaw.mock.calls.length).toBe(base + 1);

    await app.inject({ method: "GET", url: "/health" });
    expect(prismaMock.$queryRaw.mock.calls.length).toBe(base + 2);
  });

  it("GET /internal/health recusa cliente externo sem token", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/internal/health",
      remoteAddress: "203.0.113.50",
    });

    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({
      message: "Acesso não autorizado",
    });
  });

  it("GET /internal/health aceita loopback com diagnóstico completo", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/internal/health",
    });

    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      status: string;
      uptime: number;
      role: string;
      migrationsCheckedAt: string;
      checks: Record<string, unknown>;
    };
    expect(["ok", "degraded"]).toContain(body.status);
    expect(typeof body.uptime).toBe("number");
    expect(typeof body.role).toBe("string");
    expect(typeof body.migrationsCheckedAt).toBe("string");
    expect(body.checks.postgres).toBeDefined();
    expect(body.checks.redis).toBeDefined();
    expect(body.checks.migrations).toBeDefined();
    expect(body.checks.storage).toBeDefined();
  });

  it("GET /internal/health aceita token válido e recusa token errado", async () => {
    process.env.INTERNAL_HEALTH_TOKEN = "internal-health-token-abc123";

    const wrong = await app.inject({
      method: "GET",
      url: "/internal/health",
      remoteAddress: "203.0.113.60",
      headers: { "x-internal-health-token": "errado" },
    });
    expect(wrong.statusCode).toBe(401);

    const valid = await app.inject({
      method: "GET",
      url: "/internal/health",
      remoteAddress: "203.0.113.60",
      headers: { "x-internal-health-token": "internal-health-token-abc123" },
    });
    expect(valid.statusCode).toBe(200);
  });

  it("X-Forwarded-For forjado não autoriza /internal/health (fail closed)", async () => {
    const { isInternalHealthAuthorized } = await import("./health");

    // Peer TCP desconhecido (p. ex. atrás de unix socket) e `request.ip`
    // vindo do X-Forwarded-For forjado como 127.0.0.1 — que é exatamente o
    // que Fastify devolve quando TRUST_PROXY está ativo. O loopback precisa
    // vir do peer real, nunca do header.
    const forged = {
      raw: { socket: { remoteAddress: undefined } },
      ip: "127.0.0.1",
      headers: {},
    } as unknown as Parameters<typeof isInternalHealthAuthorized>[0];

    expect(isInternalHealthAuthorized(forged)).toBe(false);
  });

  it("cliente externo forjando X-Forwarded-For de loopback continua 401", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/internal/health",
      remoteAddress: "203.0.113.80",
      headers: { "x-forwarded-for": "127.0.0.1" },
    });
    expect(response.statusCode).toBe(401);
  });

  it("produção: loopback sem token é recusado (token sempre, sem exceção)", async () => {
    const { isInternalHealthAuthorized } = await import("./health");
    const prevEnv = process.env.NODE_ENV;
    const prevToken = process.env.INTERNAL_HEALTH_TOKEN;
    process.env.NODE_ENV = "production";
    try {
      delete process.env.INTERNAL_HEALTH_TOKEN;
      const loopbackNoToken = {
        raw: { socket: { remoteAddress: "::ffff:127.0.0.1" } },
        headers: {},
      } as unknown as Parameters<typeof isInternalHealthAuthorized>[0];
      expect(isInternalHealthAuthorized(loopbackNoToken)).toBe(false);

      process.env.INTERNAL_HEALTH_TOKEN = "internal-health-token-abc123";
      const loopbackValidToken = {
        raw: { socket: { remoteAddress: "127.0.0.1" } },
        headers: { "x-internal-health-token": "internal-health-token-abc123" },
      } as unknown as Parameters<typeof isInternalHealthAuthorized>[0];
      expect(isInternalHealthAuthorized(loopbackValidToken)).toBe(true);

      const loopbackWrongToken = {
        raw: { socket: { remoteAddress: "127.0.0.1" } },
        headers: { "x-internal-health-token": "errado" },
      } as unknown as Parameters<typeof isInternalHealthAuthorized>[0];
      expect(isInternalHealthAuthorized(loopbackWrongToken)).toBe(false);
    } finally {
      process.env.NODE_ENV = prevEnv;
      if (prevToken === undefined) delete process.env.INTERNAL_HEALTH_TOKEN;
      else process.env.INTERNAL_HEALTH_TOKEN = prevToken;
    }
  });

  it("fora de produção: loopback segue isento do token (dev preservado)", async () => {
    const { isInternalHealthAuthorized } = await import("./health");
    const prevEnv = process.env.NODE_ENV;
    const prevToken = process.env.INTERNAL_HEALTH_TOKEN;
    process.env.NODE_ENV = "test";
    delete process.env.INTERNAL_HEALTH_TOKEN;
    try {
      const loopback = {
        raw: { socket: { remoteAddress: "127.0.0.1" } },
        headers: {},
      } as unknown as Parameters<typeof isInternalHealthAuthorized>[0];
      expect(isInternalHealthAuthorized(loopback)).toBe(true);
    } finally {
      process.env.NODE_ENV = prevEnv;
      if (prevToken !== undefined) process.env.INTERNAL_HEALTH_TOKEN = prevToken;
    }
  });
});
