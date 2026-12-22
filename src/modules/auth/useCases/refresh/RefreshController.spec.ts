/// <reference types="vitest/globals" />
import type { FastifyReply, FastifyRequest } from "fastify";
import type { CookieSerializeOptions } from "@fastify/cookie";
import { sign } from "jsonwebtoken";
import auth from "@/config/auth";

describe("RefreshController rotation", () => {
  const userId = "22222222-2222-4222-8222-222222222222";

  type TokenRow = { token: string; userId: string; expiresAt: Date; createdAt: Date };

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

  const sid = "99999999-9999-4999-8999-999999999999";
  const tokenId = "refresh-row";
  function sessionCookie() {
    return sign({ sub: userId, sid, purpose: "session" }, auth.refreshSecret, { expiresIn: "7d" });
  }

  function tokenStore(initial: TokenRow) {
    const store = new Map<string, TokenRow & { id: string; purpose: string }>();
    store.set(initial.token, { ...initial, id: tokenId, purpose: "session" });
    type Filter = {
      id?: string;
      token?: string;
      userId: string;
      purpose: string;
      expiresAt?: { gt: Date };
    };
    const lookup = (where: Filter) =>
      [...store.values()].find(
        (row) =>
          row.userId === where.userId &&
          row.purpose === where.purpose &&
          (!where.id || row.id === where.id) &&
          (!where.token || row.token === where.token) &&
          (!where.expiresAt || row.expiresAt > where.expiresAt.gt)
      );
    const session = {
      userId,
      revokedAt: null,
      expiresAt: initial.expiresAt,
      refreshTokenId: tokenId,
    };
    return {
      store,
      prisma: {
        userSession: {
          findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
            where.id === sid ? session : null
          ),
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        refreshToken: {
          findFirst: vi.fn(async ({ where }: { where: Filter }) => lookup(where) ?? null),
          updateMany: vi.fn(
            async ({ where, data }: { where: Filter; data: Omit<TokenRow, "userId"> }) => {
              const row = lookup(where);
              if (!row) return { count: 0 };
              store.delete(row.token);
              store.set(data.token, { ...row, ...data });
              return { count: 1 };
            }
          ),
        },
        accessLog: { create: vi.fn().mockResolvedValue({}) },
      },
    };
  }

  type ActivityFailure = "postgres-permission-denied" | "postgres-unavailable" | "redis";

  async function loadRefreshController(
    prismaMock: unknown,
    options: { activityFailure?: ActivityFailure; active?: boolean; deletedAt?: Date } = {}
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
          ? Object.assign(new Error("permission denied for table user_activity_daily"), {
              code: "P2010",
            })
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
              active: options.active ?? true,
              deletedAt: options.deletedAt ?? null,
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

  const freshToken = (token: string): TokenRow => ({
    token,
    userId,
    expiresAt: new Date(Date.now() + 60_000),
    createdAt: new Date(),
  });

  it("não restaura uma sessão com o token recém-criado de outro dispositivo", async () => {
    const token = sessionCookie();
    const { store, prisma } = tokenStore(freshToken(token));
    store.clear();
    const other = sign({ sub: userId, sid: "outro", purpose: "session" }, auth.refreshSecret);
    store.set(other, { ...freshToken(other), id: "outro-registro", purpose: "session" });
    const { controller } = await loadRefreshController(prisma);
    const { reply, state } = replyCapture();
    await controller.handle(refreshRequest(token), reply);
    expect(state.statusCode).toBe(401);
    expect(state.cookies).toBeUndefined();
    expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
  });

  it("um cookie de dispositivo lembrado não renova a sessão", async () => {
    const token = sign({ sub: userId, purpose: "remembered_device" }, auth.refreshSecret);
    const { prisma } = tokenStore(freshToken(token));
    const { controller } = await loadRefreshController(prisma);
    const { reply, state } = replyCapture();
    await controller.handle(refreshRequest(token), reply);
    expect(state.statusCode).toBe(401);
    expect(prisma.refreshToken.findFirst).not.toHaveBeenCalled();
  });

  it("recusa a sessão encerrada durante a atualização de validade", async () => {
    const token = sessionCookie();
    const { prisma } = tokenStore(freshToken(token));
    const { controller } = await loadRefreshController(prisma);
    prisma.userSession.updateMany.mockImplementationOnce(async () => {
      prisma.userSession.findUnique.mockResolvedValue(null);
      return { count: 0 };
    });
    const { reply, state } = replyCapture();
    await controller.handle(refreshRequest(token), reply);
    expect(state.statusCode).toBe(401);
    expect(state.cookies).toBeUndefined();
  });

  it("renova cookie legado somente com o valor exato", async () => {
    const token = sign({ sub: userId }, auth.refreshSecret);
    const { prisma } = tokenStore(freshToken(token));
    const { controller } = await loadRefreshController(prisma);
    const first = replyCapture();
    await controller.handle(refreshRequest(token), first.reply);
    expect(first.state.statusCode).toBe(200);
    const stale = replyCapture();
    await controller.handle(refreshRequest(token), stale.reply);
    expect(stale.state.statusCode).toBe(401);
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledTimes(1);
  });

  it.each([{ active: false }, { deletedAt: new Date() }])(
    "nega usuário indisponível %o",
    async (override) => {
      const token = sessionCookie();
      const { prisma } = tokenStore(freshToken(token));
      const { controller } = await loadRefreshController(prisma, override);
      const { reply, state } = replyCapture();
      await controller.handle(refreshRequest(token), reply);
      expect(state.statusCode).toBe(401);
      expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
    }
  );

  it("não recria o token se o logout vence a rotação", async () => {
    const token = sessionCookie();
    const { store, prisma } = tokenStore(freshToken(token));
    const { controller } = await loadRefreshController(prisma);
    prisma.refreshToken.updateMany.mockImplementationOnce(async () => {
      store.clear();
      return { count: 0 };
    });
    const { reply, state } = replyCapture();
    await controller.handle(refreshRequest(token), reply);
    expect(state.statusCode).toBe(401);
    expect(state.cookies).toBeUndefined();
    expect(store.size).toBe(0);
  });

  it("rotates refresh and allows reuse of the previous token within the grace window", async () => {
    const refreshToken = sessionCookie();
    const { store, prisma: prismaMock } = tokenStore({
      token: refreshToken,
      userId,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      createdAt: new Date(Date.now() - 60_000),
    });

    const { controller, recordUserActivity } = await loadRefreshController(prismaMock);

    const first = replyCapture();
    await controller.handle(refreshRequest(refreshToken), first.reply);
    expect(first.state.statusCode).toBe(200);
    expect(first.state.body?.accessToken).toBeTypeOf("string");
    expect(store.has(refreshToken)).toBe(false);
    expect(recordUserActivity).toHaveBeenCalledTimes(1);
    expect(recordUserActivity).toHaveBeenCalledWith(userId);

    const reuse = replyCapture();
    await controller.handle(refreshRequest(refreshToken), reuse.reply);
    expect(reuse.state.statusCode).toBe(200);
    expect(reuse.state.body?.accessToken).toBeTypeOf("string");
    expect(reuse.state.cookies?.refresh_token).toBe(first.state.cookies?.refresh_token);
    expect(recordUserActivity).toHaveBeenCalledTimes(2);

    vi.restoreAllMocks();
    vi.resetModules();
  });

  it.each(["postgres-permission-denied", "postgres-unavailable", "redis"] as const)(
    "mantém o refresh concluído quando a atividade falha no %s",
    async (failure) => {
      const refreshToken = sessionCookie();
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

      await controller.handle(refreshRequest(refreshToken, "203.0.113.62", "test-browser"), reply);

      expect(state.statusCode).toBe(200);
      expect(state.body?.accessToken).toBeTypeOf("string");
      expect(activity.loggerWarn).toHaveBeenCalledTimes(1);
      expect(activity.loggerWarn).toHaveBeenCalledWith(
        expect.objectContaining({
          dependency: failure === "redis" ? "redis" : "postgres",
        }),
        "failed to record daily user activity"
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
    }
  );

  it("rejects reuse of the previous token after the grace window", async () => {
    const refreshToken = sessionCookie();
    const { store, prisma: prismaMock } = tokenStore({
      token: refreshToken,
      userId,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      createdAt: new Date(Date.now() - 60_000),
    });

    const { controller } = await loadRefreshController(prismaMock);

    const first = replyCapture();
    await controller.handle(refreshRequest(refreshToken), first.reply);
    expect(first.state.statusCode).toBe(200);
    for (const row of store.values()) {
      row.createdAt = new Date(Date.now() - 30_000);
    }

    const reuse = replyCapture();
    await controller.handle(refreshRequest(refreshToken), reuse.reply);
    expect(reuse.state.statusCode).toBe(401);
    expect(reuse.state.body).toEqual({ message: "Refresh token inválido" });

    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("duas abas recarregando ao mesmo tempo: as duas renovam e nenhuma é deslogada", async () => {
    const startToken = sessionCookie();
    const { store, prisma: prismaMock } = tokenStore({
      token: startToken,
      userId,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      createdAt: new Date(),
    });

    const { controller } = await loadRefreshController(prismaMock);
    const requestWithStartToken = () => refreshRequest(startToken);

    // As duas abas disparam o refresh com o MESMO cookie: a rotação da aba A
    // ainda não foi aplicada no jar da aba B.
    const tabA = replyCapture();
    const tabB = replyCapture();
    await Promise.all([
      controller.handle(requestWithStartToken(), tabA.reply),
      controller.handle(requestWithStartToken(), tabB.reply),
    ]);
    expect(prismaMock.refreshToken.updateMany).toHaveBeenCalledTimes(2);
    expect(prismaMock.userSession.updateMany).toHaveBeenCalledTimes(1);

    expect(tabA.state.statusCode).toBe(200);
    expect(tabB.state.statusCode).toBe(200);
    expect(tabA.state.body?.accessToken).toBeTypeOf("string");
    expect(tabB.state.body?.accessToken).toBeTypeOf("string");
    // A aba B recebe o cookie corrente (o mesmo da aba A) em vez de sessão nova.
    expect(tabB.state.cookies?.refresh_token).toBe(tabA.state.cookies?.refresh_token);

    // Nenhuma aba ficou sem sessão: o próximo load renova normalmente e
    // continua existindo exatamente um refresh token vivo.
    const next = replyCapture();
    await controller.handle(refreshRequest(tabA.state.cookies?.refresh_token), next.reply);
    expect(next.state.statusCode).toBe(200);
    expect(store.size).toBe(1);

    vi.restoreAllMocks();
    vi.resetModules();
  });
});
