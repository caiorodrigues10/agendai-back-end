import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Item 3 da rodada de correções: a idempotência por `messageId` precisa ser
 * uma chave com TTL no Redis (a Evolution reenvia a mesma mensagem em
 * retries; sem TTL a chave cresceria para sempre).
 */

const redis = vi.hoisted(() => ({
  get: vi.fn(),
  set: vi.fn(),
  del: vi.fn(),
  incr: vi.fn(),
  expire: vi.fn(),
}));

vi.mock("@/shared/infra/queue/redisConnection", () => ({
  getApiRedisConnection: () => redis,
}));

import { InMemoryOwnerBotStore, RedisOwnerBotStore } from "./ownerBotStore";

describe("ownerBotStore — idempotência por messageId", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("grava a chave da mensagem com TTL e recusa a reentrega", async () => {
    redis.set.mockResolvedValueOnce("OK").mockResolvedValueOnce(null);
    const store = new RedisOwnerBotStore(redis as never);

    const primeira = await store.markMessageSeen("msg-1");
    const segunda = await store.markMessageSeen("msg-1");

    expect(primeira).toBe(false);
    expect(segunda).toBe(true);
    expect(redis.set).toHaveBeenNthCalledWith(
      1,
      "ownerbot:msg:msg-1",
      "1",
      "EX",
      24 * 60 * 60,
      "NX"
    );
    expect(redis.set).toHaveBeenNthCalledWith(
      2,
      "ownerbot:msg:msg-1",
      "1",
      "EX",
      24 * 60 * 60,
      "NX"
    );
  });
});

describe("ownerBotStore — processamento (begin/complete/release)", () => {
  it("só conclui após complete; release libera para o retry", async () => {
    const store = new InMemoryOwnerBotStore();

    expect(await store.beginMessageProcessing("m1")).toBe(true);
    // Concorrente com a mesma mensagem: não adquire.
    expect(await store.beginMessageProcessing("m1")).toBe(false);

    await store.releaseMessageProcessing("m1");
    expect(await store.beginMessageProcessing("m1")).toBe(true);

    await store.completeMessageProcessing("m1");
    await store.releaseMessageProcessing("m1");
    // Concluída não volta a processar.
    expect(await store.beginMessageProcessing("m1")).toBe(false);
  });

  it("unidade selecionada persiste além do estado", async () => {
    const store = new InMemoryOwnerBotStore();
    await store.setSelectedShop("5511", "shop-2");
    expect(await store.getSelectedShop("5511")).toBe("shop-2");
  });

  it("operação é consumida uma única vez", async () => {
    const store = new InMemoryOwnerBotStore();
    expect(await store.consumeOperation("op-1")).toBe(true);
    expect(await store.consumeOperation("op-1")).toBe(false);
  });

  it("estado do fallback em memória expira pelo TTL de gravação", async () => {
    vi.useFakeTimers();
    try {
      const store = new InMemoryOwnerBotStore();
      await store.setState("5511", { updatedAt: Date.now() });
      expect(await store.getState("5511")).not.toBeNull();
      vi.setSystemTime(Date.now() + 16 * 60 * 1000);
      expect(await store.getState("5511")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
