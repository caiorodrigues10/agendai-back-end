import { describe, expect, it, vi } from "vitest";

const redis = vi.hoisted(() => ({
  lindex: vi.fn().mockRejectedValue(new Error("Redis fora")),
  lrange: vi.fn().mockRejectedValue(new Error("Redis fora")),
}));
vi.mock("@/shared/infra/queue/redisConnection", () => ({ getRedisConnection: () => redis }));

import { classify, listErrors, reportError } from "./errorLog";

describe("erros no painel", () => {
  it("continua registrando com o Redis fora e agrupa repetições", async () => {
    vi.stubEnv("VITEST", "");
    await reportError("evolution", "falha no 5511912345678");
    await reportError("evolution", "falha no 5511912345678");
    vi.unstubAllEnvs();
    const [first, second] = await listErrors();
    expect(first?.source).toBe("redis");
    expect(second).toMatchObject({ message: "falha no •••5678", count: 2 });
  });

  it("reconhece erro de banco", () => {
    expect(classify(new Error("PrismaClientKnownRequestError"), "servidor")).toBe("banco");
  });
});
