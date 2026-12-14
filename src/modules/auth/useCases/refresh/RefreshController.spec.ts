/// <reference types="vitest/globals" />
import type { FastifyReply, FastifyRequest } from "fastify";
import type { CookieSerializeOptions } from "@fastify/cookie";
import { sign } from "jsonwebtoken";
import auth from "@/config/auth";

describe("RefreshController rotation", () => {
  const userId = "22222222-2222-4222-8222-222222222222";

  type TokenRow = { token: string; userId: string; expiresAt: Date; createdAt: Date };

  type TokenFilter = {
    token?: string;
    userId?: string;
    createdAt?: { gte: Date };
    expiresAt?: { gt: Date };
  };

  function refreshRequest(token: string | undefined, ip = "127.0.0.1", agent = "test") {
    const request: Pick<FastifyRequest, "cookies" | "ip" | "headers"> = {
      cookies: { refresh_token: token },
      ip,
      headers: { "user-agent": agent },
    };
    return request as FastifyRequest;
  }

  function replyCapture() {
    type Body = { accessToken?: string; message?: string };
    const state: {
      statusCode?: number;
      body?: Body;
      cookies?: Record<string, string>;
      cookieOptions?: Record<string, CookieSerializeOptions>;
    } = {};
    const cookies: Record<string, string> = {};
    const reply: FastifyReply = {
      status(code: number) {
        state.statusCode = code;
        return reply;
      },
      send(body: Body) {
        state.body = body;
        return reply;
      },
      setCookie(name: string, value: string, opts: CookieSerializeOptions) {
        cookies[name] = value;
        state.cookies = cookies;
        state.cookieOptions = { ...(state.cookieOptions ?? {}), [name]: opts };
        return reply;
      },
    } as FastifyReply;
    return { reply, state };
  }

  function tokenStore(initial: TokenRow) {
    const store = new Map<string, TokenRow>();
    store.set(initial.token, initial);
    const matches = (row: TokenRow, where: TokenFilter) => {
      if (where.token && row.token !== where.token) return false;
      if (where.userId && row.userId !== where.userId) return false;
      if (where.createdAt?.gte && row.createdAt < where.createdAt.gte) return false;
      if (where.expiresAt?.gt && !(row.expiresAt > where.expiresAt.gt)) return false;
      return true;
    };
    return {
      store,
      prisma: {
        refreshToken: {
          findFirst: vi.fn(async ({ where, orderBy }: { where: TokenFilter; orderBy?: { createdAt: string } }) => {
            const rows = [...store.values()].filter((row) => matches(row, where));
            if (orderBy?.createdAt === "desc") {
              rows.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
            }
            return rows[0] ?? null;
          }),
          deleteMany: vi.fn(async ({ where }: { where: { token: string } }) => {
            store.delete(where.token);
            return { count: 1 };
          }),
          create: vi.fn(async ({ data }: { data: { token: string; userId: string; expiresAt: Date } }) => {
            const row = { ...data, createdAt: new Date() };
            store.set(data.token, row);
            return row;
          }),
        },
        accessLog: { create: vi.fn().mockResolvedValue({}) },
      },
    };
  }

  type ActivityFailure =
    | "postgres-permission-denied"
    | "postgres-unavailable"
    | "redis";

  async function loadRefreshController(
    prismaMock: unknown,
    options: { activityFailure?: ActivityFailure } = {},
  ) {
    vi.resetModules();
    const recordUserActivity = vi.fn().mockResolvedValue(undefined);
    const activityRedisSet = vi.fn();
    const activityRedisDel = vi.fn();
    const activityUpsert = vi.fn();
    const activityLoggerWarn = vi.fn();

    vi.doUnmock("@/modules/traffic/infra/userActivity");
    if (
      options.activityFailure === "postgres-permission-denied" ||
      options.activityFailure === "postgres-unavailable"
    ) {
      activityRedisSet.mockResolvedValue("OK");
      activityRedisDel.mockResolvedValue(1);
      const postgresError =
        options.activityFailure === "postgres-permission-denied"
          ? Object.assign(
              new Error("permission denied for table user_activity_daily"),
              { code: "P2010" },
            )
          : Object.assign(new Error("database connection failed"), {
              name: "PrismaClientInitializationError",
              code: "P1001",
            });
      activityUpsert.mockRejectedValue(postgresError);
    } else if (options.activityFailure === "redis") {
      const redisError = Object.assign(new Error("Redis unavailable"), {
        name: "ConnectionError",
      });
      activityRedisSet.mockRejectedValue(redisError);
      activityRedisDel.mockRejectedValue(redisError);
    }

    vi.doMock("@/shared/services/accessLogService", () => ({
      logAccess: vi.fn().mockResolvedValue(undefined),
    }));
    if (options.activityFailure) {
      (prismaMock as { userActivityDaily?: unknown }).userActivityDaily = {
        upsert: activityUpsert,
      };
      vi.doMock("@/shared/infra/queue/redisConnection", () => ({
        getApiRedisConnection: () => ({
          set: activityRedisSet,
          del: activityRedisDel,
        }),
      }));
      vi.doMock("@/shared/utils/logger", () => ({
        getModuleLogger: () => ({
          warn: activityLoggerWarn,
          info: vi.fn(),
          error: vi.fn(),
        }),
      }));
    } else {
      vi.doMock("@/modules/traffic/infra/userActivity", () => ({
        recordUserActivity,
      }));
    }
    vi.doMock("@/libs/prismaClient", () => ({ prisma: prismaMock }));
    vi.doMock("tsyringe", () => ({
      container: {
        resolve: () => ({
          async findById(id: string) {
            if (id !== userId) return null;
            return {
              id: userId,
              name: "Synthetic Owner",
              email: "owner@example.test",
              role: "OWNER",
              barbershopId: "11111111-1111-4111-8111-111111111111",
              cpf: null,
            };
          },
        }),
      },
    }));
    const { RefreshController } = await import("./RefreshController");
    return {
      controller: new RefreshController(),
      recordUserActivity,
      activity: {
        redisSet: activityRedisSet,
        redisDel: activityRedisDel,
        upsert: activityUpsert,
        loggerWarn: activityLoggerWarn,
      },
    };
  }

  it("rotates refresh and allows reuse of the previous token within the grace window", async () => {
    const refreshToken = sign({ sub: userId }, auth.refreshSecret, { expiresIn: "7d" });
    const { store, prisma: prismaMock } = tokenStore({
      token: refreshToken,
      userId,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      createdAt: new Date(Date.now() - 60_000),
    });

    const { controller, recordUserActivity } = await loadRefreshController(prismaMock);

    const first = replyCapture();
    await controller.handle(
      refreshRequest(refreshToken),
      first.reply
    );
    expect(first.state.statusCode).toBe(200);
    expect(first.state.body?.accessToken).toBeTypeOf("string");
    expect(store.has(refreshToken)).toBe(false);
    expect(recordUserActivity).toHaveBeenCalledTimes(1);
    expect(recordUserActivity).toHaveBeenCalledWith(userId);

    const reuse = replyCapture();
    await controller.handle(
      refreshRequest(refreshToken),
      reuse.reply
    );
    expect(reuse.state.statusCode).toBe(200);
    expect(reuse.state.body?.accessToken).toBeTypeOf("string");
    expect(reuse.state.cookies?.refresh_token).toBe(first.state.cookies?.refresh_token);
    expect(recordUserActivity).toHaveBeenCalledTimes(2);

    vi.restoreAllMocks();
    vi.resetModules();
  });

  it.each([
    "postgres-permission-denied",
    "postgres-unavailable",
    "redis",
  ] as const)(
    "mantém o refresh concluído quando a atividade falha no %s",
    async (failure) => {
      const refreshToken = sign({ sub: userId }, auth.refreshSecret, { expiresIn: "7d" });
      const { prisma: prismaMock } = tokenStore({
        token: refreshToken,
        userId,
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        createdAt: new Date(Date.now() - 60_000),
      });

      const { controller, activity } = await loadRefreshController(prismaMock, {
        activityFailure: failure,
      });
      const { reply, state } = replyCapture();

      await controller.handle(
        refreshRequest(refreshToken, "203.0.113.62", "test-browser"),
        reply,
      );

      expect(state.statusCode).toBe(200);
      expect(state.body?.accessToken).toBeTypeOf("string");
      expect(activity.loggerWarn).toHaveBeenCalledTimes(1);
      expect(activity.loggerWarn).toHaveBeenCalledWith(
        expect.objectContaining({
          dependency: failure === "redis" ? "redis" : "postgres",
        }),
        "failed to record daily user activity",
      );
      expect(activity.redisSet).toHaveBeenCalledTimes(1);
      if (failure === "redis") {
        expect(activity.upsert).not.toHaveBeenCalled();
      } else {
        expect(activity.upsert).toHaveBeenCalledTimes(1);
      }

      const logged = JSON.stringify(activity.loggerWarn.mock.calls);
      expect(logged).not.toContain(userId);
      expect(logged).not.toContain("owner@example.test");
      expect(logged).not.toContain("203.0.113.62");
      expect(logged).not.toContain(refreshToken);
      expect(logged).not.toContain("permission denied for table user_activity_daily");
      expect(logged).not.toContain("database connection failed");
      expect(logged).not.toContain("Redis unavailable");
    },
  );

  it("rejects reuse of the previous token after the grace window", async () => {
    const refreshToken = sign({ sub: userId }, auth.refreshSecret, { expiresIn: "7d" });
    const { store, prisma: prismaMock } = tokenStore({
      token: refreshToken,
      userId,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      createdAt: new Date(Date.now() - 60_000),
    });

    const { controller } = await loadRefreshController(prismaMock);

    const first = replyCapture();
    await controller.handle(
      refreshRequest(refreshToken),
      first.reply
    );
    expect(first.state.statusCode).toBe(200);
    for (const row of store.values()) {
      row.createdAt = new Date(Date.now() - 30_000);
    }

    const reuse = replyCapture();
    await controller.handle(
      refreshRequest(refreshToken),
      reuse.reply
    );
    expect(reuse.state.statusCode).toBe(401);
    expect(reuse.state.body).toEqual({ message: "Refresh token inválido" });

    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("duas abas recarregando ao mesmo tempo: as duas renovam e nenhuma é deslogada", async () => {
    const startToken = sign({ sub: userId }, auth.refreshSecret, { expiresIn: "7d" });
    const { store, prisma: prismaMock } = tokenStore({
      token: startToken,
      userId,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      createdAt: new Date(),
    });

    const { controller } = await loadRefreshController(prismaMock);
    const requestWithStartToken = () =>
      refreshRequest(startToken);

    // As duas abas disparam o refresh com o MESMO cookie: a rotação da aba A
    // ainda não foi aplicada no jar da aba B.
    const tabA = replyCapture();
    await controller.handle(requestWithStartToken(), tabA.reply);
    const tabB = replyCapture();
    await controller.handle(requestWithStartToken(), tabB.reply);

    expect(tabA.state.statusCode).toBe(200);
    expect(tabB.state.statusCode).toBe(200);
    expect(tabA.state.body?.accessToken).toBeTypeOf("string");
    expect(tabB.state.body?.accessToken).toBeTypeOf("string");
    // A aba B recebe o cookie corrente (o mesmo da aba A) em vez de sessão nova.
    expect(tabB.state.cookies?.refresh_token).toBe(tabA.state.cookies?.refresh_token);

    // Nenhuma aba ficou sem sessão: o próximo load renova normalmente e
    // continua existindo exatamente um refresh token vivo.
    const next = replyCapture();
    await controller.handle(
      refreshRequest(tabA.state.cookies?.refresh_token),
      next.reply
    );
    expect(next.state.statusCode).toBe(200);
    expect(store.size).toBe(1);

    vi.restoreAllMocks();
    vi.resetModules();
  });
});
