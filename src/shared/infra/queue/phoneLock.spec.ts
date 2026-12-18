import { describe, expect, it, vi } from "vitest";

const redis = vi.hoisted(() => ({
  set: vi.fn(),
  eval: vi.fn(),
}));

vi.mock("./redisConnection", () => ({
  getApiRedisConnection: () => redis,
}));

import { withPhoneLock } from "./phoneLock";

describe("withPhoneLock", () => {
  it("executa e libera o lock ao concluir", async () => {
    redis.set.mockResolvedValue("OK");
    redis.eval.mockResolvedValue(1);
    const fn = vi.fn(async () => "done");

    await expect(withPhoneLock("ownerbot:5511", fn)).resolves.toBe("done");
    expect(fn).toHaveBeenCalledTimes(1);
    expect(redis.eval).toHaveBeenCalledTimes(1);
  });

  it("lança para o BullMQ reagendar quando a conversa está ocupada", async () => {
    redis.set.mockResolvedValue(null);
    const fn = vi.fn(async () => "done");

    await expect(withPhoneLock("ownerbot:5511", fn)).rejects.toThrow("Conversa ocupada");
    expect(fn).not.toHaveBeenCalled();
  });

  it("falha do Redis impede execução concorrente e permite retry pelo BullMQ", async () => {
    redis.set.mockRejectedValue(new Error("redis fora"));
    const fn = vi.fn(async () => "done");

    await expect(withPhoneLock("ownerbot:5511", fn)).rejects.toThrow("reservar a conversa");
    expect(fn).not.toHaveBeenCalled();
  });
});
