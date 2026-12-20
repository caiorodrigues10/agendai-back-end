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

  it("release é best-effort: sem Redis usa a memória e não propaga o erro", async () => {
    redis.eval.mockRejectedValueOnce(new Error("redis indisponível"));
    const store = new RedisOwnerBotStore(redis as never);

    // O release acontece dentro dos handlers de erro do serviço: quebrar aqui
    // esconderia o erro original. O slot volta pela memória local.
    await expect(store.releaseOperation("op-release")).resolves.toBeUndefined();
  });

  it("cota de campanha expira e pode ser liberada antes do disparo", async () => {
    vi.useFakeTimers();
    try {
      const store = new InMemoryOwnerBotStore();
      expect(await store.allowCampaign("shop-1", "op-1")).toBe(true);
      expect(await store.allowCampaign("shop-1")).toBe(false);

      await store.releaseCampaign("shop-1", "op-1");
      expect(await store.allowCampaign("shop-1")).toBe(true);

      vi.setSystemTime(Date.now() + 27 * 60 * 60 * 1000);
      expect(await store.allowCampaign("shop-1")).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("bloqueia campanha quando o Redis não consegue coordenar a cota", async () => {
    redis.eval.mockRejectedValueOnce(new Error("redis indisponível"));
    const store = new RedisOwnerBotStore(redis as never);

    // Fail-closed: sem coordenação entre instâncias não há envio em massa.
    expect(await store.allowCampaign("shop-1")).toBe(false);
  });

  it("estado gravado durante a queda fica na memória e a gravação usa chave protegida", async () => {
    const store = new RedisOwnerBotStore(redis as never);
    redis.set.mockRejectedValueOnce(new Error("redis indisponível"));
    await store.setState("5511", { updatedAt: 200 });

    redis.get.mockResolvedValueOnce(JSON.stringify({ updatedAt: 100 }));

    const state = await store.getState("5511");

    // A cópia nova vence a antiga do Redis e a tentativa de gravação não
    // vaza telefone nem estado em texto claro.
    expect(state?.updatedAt).toBe(200);
    const [key, payload, ...rest] = redis.set.mock.calls[redis.set.mock.calls.length - 1];
    expect(key).toMatch(/^ownerbot:state:[a-f0-9]{64}$/);
    expect(String(payload)).not.toContain("updatedAt");
    expect(rest).toEqual(["EX", 15 * 60]);
  });

  it("não ressuscita no Redis um estado limpo durante a queda", async () => {
    const store = new RedisOwnerBotStore(redis as never);
    redis.del.mockRejectedValueOnce(new Error("redis indisponível"));
    await store.clearState("5511");

    redis.get.mockResolvedValueOnce(JSON.stringify({ updatedAt: 100 }));

    expect(await store.getState("5511")).toBeNull();
    expect(redis.del).toHaveBeenLastCalledWith(
      expect.stringMatching(/^ownerbot:state:[a-f0-9]{64}$/)
    );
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

describe("ownerBotStore — proteção do estado Redis", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("criptografa o estado e usa uma chave sem o telefone", async () => {
    redis.set.mockResolvedValue("OK");
    const store = new RedisOwnerBotStore(redis as never);
    const phone = "5511999999999";
    const state = {
      updatedAt: Date.now(),
      flow: {
        kind: "SCHEDULE" as const,
        step: "CONFIRM" as const,
        clientPhone: phone,
        entities: { raw: "cpf 12345678909 e maria@exemplo.com" },
      },
    };

    await store.setState(phone, state);

    const [key, payload] = redis.set.mock.calls[0];
    expect(key).not.toContain(phone);
    expect(key).toMatch(/^ownerbot:state:[a-f0-9]{64}$/);
    expect(payload).not.toContain(phone);
    expect(payload).not.toContain("12345678909");
    expect(payload).not.toContain("maria@exemplo.com");

    redis.get.mockResolvedValue(payload);
    await expect(store.getState(phone)).resolves.toEqual(state);
  });

  it("não grava o telefone do dono na chave da unidade selecionada", async () => {
    redis.set.mockResolvedValue("OK");
    redis.get.mockResolvedValue("shop-2");
    const store = new RedisOwnerBotStore(redis as never);
    const phone = "5511999999999";

    await store.setSelectedShop(phone, "shop-2");

    expect(redis.set.mock.calls[0][0]).not.toContain(phone);
    await expect(store.getSelectedShop(phone)).resolves.toBe("shop-2");
  });
});

describe("ownerBotStore — lifecycle da operação", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("permite apenas um claimant concorrente", async () => {
    const store = new InMemoryOwnerBotStore();

    const claims = await Promise.all([store.claimOperation("op-1"), store.claimOperation("op-1")]);

    expect(claims.filter(Boolean)).toHaveLength(1);
  });

  it("release libera a mesma operação para um retry posterior", async () => {
    const store = new InMemoryOwnerBotStore();

    expect(await store.claimOperation("op-1")).toBe(true);
    expect(await store.claimOperation("op-1")).toBe(false);

    await store.releaseOperation("op-1");

    expect(await store.claimOperation("op-1")).toBe(true);
  });

  it("operação concluída não pode ser reivindicada novamente", async () => {
    const store = new InMemoryOwnerBotStore();

    expect(await store.claimOperation("op-1")).toBe(true);
    await store.completeOperation("op-1");
    await store.releaseOperation("op-1");

    expect(await store.claimOperation("op-1")).toBe(false);
  });

  it("expira a operação em processamento após o TTL de dez minutos", async () => {
    vi.useFakeTimers();
    try {
      const store = new InMemoryOwnerBotStore();

      expect(await store.claimOperation("op-1")).toBe(true);
      expect(await store.claimOperation("op-1")).toBe(false);

      vi.setSystemTime(Date.now() + 11 * 60 * 1000);

      expect(await store.claimOperation("op-1")).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("Redis usa SET NX no claim e compare-and-delete no release", async () => {
    redis.set
      .mockResolvedValueOnce("OK")
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce("OK")
      .mockResolvedValueOnce(null);
    redis.eval.mockResolvedValueOnce(1);
    const store = new RedisOwnerBotStore(redis as never);

    expect(await store.claimOperation("op-1")).toBe(true);
    expect(await store.claimOperation("op-1")).toBe(false);
    await store.completeOperation("op-1");
    expect(await store.claimOperation("op-1")).toBe(false);
    await store.releaseOperation("op-1");

    expect(redis.set).toHaveBeenNthCalledWith(
      1,
      "ownerbot:op:op-1",
      "PROCESSING",
      "EX",
      10 * 60,
      "NX"
    );
    expect(redis.set).toHaveBeenNthCalledWith(
      2,
      "ownerbot:op:op-1",
      "PROCESSING",
      "EX",
      10 * 60,
      "NX"
    );
    expect(redis.set).toHaveBeenNthCalledWith(3, "ownerbot:op:op-1", "DONE", "EX", 10 * 60);
    expect(redis.set).toHaveBeenNthCalledWith(
      4,
      "ownerbot:op:op-1",
      "PROCESSING",
      "EX",
      10 * 60,
      "NX"
    );
    expect(redis.eval).toHaveBeenCalledWith(
      expect.stringContaining('redis.call("GET", KEYS[1]) == "PROCESSING"'),
      1,
      "ownerbot:op:op-1"
    );
  });

  it("usa o fallback em memória quando o Redis falha", async () => {
    redis.set
      .mockRejectedValueOnce(new Error("redis indisponível"))
      .mockRejectedValueOnce(new Error("redis indisponível"))
      .mockRejectedValueOnce(new Error("redis indisponível"));
    redis.eval.mockRejectedValueOnce(new Error("redis indisponível"));
    const store = new RedisOwnerBotStore(redis as never);

    expect(await store.claimOperation("op-1")).toBe(true);
    expect(await store.claimOperation("op-1")).toBe(false);

    await store.releaseOperation("op-1");

    expect(await store.claimOperation("op-1")).toBe(true);
  });
});
