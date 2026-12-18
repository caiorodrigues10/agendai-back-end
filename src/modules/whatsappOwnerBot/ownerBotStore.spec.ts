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
  eval: vi.fn(),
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

  it("reserva de operação expira junto com o estado", async () => {
    vi.useFakeTimers();
    try {
      const store = new InMemoryOwnerBotStore();
      expect(await store.consumeOperation("op-ttl")).toBe(true);
      expect(await store.consumeOperation("op-ttl")).toBe(false);

      vi.setSystemTime(Date.now() + 16 * 60 * 1000);
      expect(await store.consumeOperation("op-ttl")).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("informa ao caller quando o Redis não confirma o release da operação", async () => {
    redis.eval.mockRejectedValueOnce(new Error("redis indisponível"));
    const store = new RedisOwnerBotStore(redis as never);

    await expect(store.releaseOperation("op-release")).rejects.toThrow("redis indisponível");
  });

  it("cota de campanha expira e pode ser liberada antes do disparo", async () => {
    vi.useFakeTimers();
    try {
      const store = new InMemoryOwnerBotStore();
      expect(await store.allowCampaign("shop-1")).toBe(true);
      expect(await store.allowCampaign("shop-1")).toBe(false);

      await store.releaseCampaign("shop-1");
      expect(await store.allowCampaign("shop-1")).toBe(true);

      vi.setSystemTime(Date.now() + 27 * 60 * 60 * 1000);
      expect(await store.allowCampaign("shop-1")).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("bloqueia campanha quando o Redis não consegue coordenar a cota", async () => {
    redis.set.mockRejectedValueOnce(new Error("redis indisponível"));
    const store = new RedisOwnerBotStore(redis as never);

    await expect(store.allowCampaign("shop-1")).rejects.toThrow("redis indisponível");
  });

  it("sincroniza no Redis o estado mais novo gravado durante a queda", async () => {
    const store = new RedisOwnerBotStore(redis as never);
    redis.set.mockRejectedValueOnce(new Error("redis indisponível"));
    await store.setState("5511", { updatedAt: 200 });

    redis.get.mockResolvedValueOnce(JSON.stringify({ updatedAt: 100 }));
    redis.set.mockResolvedValueOnce("OK");

    const state = await store.getState("5511");

    expect(state?.updatedAt).toBe(200);
    expect(redis.set).toHaveBeenLastCalledWith(
      "ownerbot:state:5511",
      JSON.stringify({ updatedAt: 200 }),
      "EX",
      15 * 60
    );
  });

  it("não ressuscita no Redis um estado limpo durante a queda", async () => {
    const store = new RedisOwnerBotStore(redis as never);
    redis.del.mockRejectedValueOnce(new Error("redis indisponível"));
    await store.clearState("5511");

    redis.get.mockResolvedValueOnce(JSON.stringify({ updatedAt: 100 }));
    redis.del.mockResolvedValueOnce(1);

    expect(await store.getState("5511")).toBeNull();
    expect(redis.del).toHaveBeenLastCalledWith("ownerbot:state:5511");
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
