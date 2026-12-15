/// <reference types="vitest/globals" />
import { getBotWorkerConcurrency, shouldRunCrons, shouldRunWorkers } from "./processRole";

describe("papel de processo", () => {
  it("registra crons apenas no scheduler (ou all)", () => {
    expect(shouldRunCrons("scheduler")).toBe(true);
    expect(shouldRunCrons("all")).toBe(true);
    expect(shouldRunCrons("api")).toBe(false);
    expect(shouldRunCrons("worker")).toBe(false);
  });

  it("workers só sobem em worker/all (api/scheduler apenas enfileiram)", () => {
    expect(shouldRunWorkers("worker")).toBe(true);
    expect(shouldRunWorkers("all")).toBe(true);
    expect(shouldRunWorkers("api")).toBe(false);
    expect(shouldRunWorkers("scheduler")).toBe(false);
  });

  it("concorrência de bot: default 5, clampada entre 1 e 10", () => {
    const original = process.env.BOT_WORKER_CONCURRENCY;
    try {
      delete process.env.BOT_WORKER_CONCURRENCY;
      expect(getBotWorkerConcurrency()).toBe(5);
      process.env.BOT_WORKER_CONCURRENCY = "2";
      expect(getBotWorkerConcurrency()).toBe(2);
      process.env.BOT_WORKER_CONCURRENCY = "99";
      expect(getBotWorkerConcurrency()).toBe(10);
      process.env.BOT_WORKER_CONCURRENCY = "0";
      expect(getBotWorkerConcurrency()).toBe(5);
    } finally {
      if (original === undefined) delete process.env.BOT_WORKER_CONCURRENCY;
      else process.env.BOT_WORKER_CONCURRENCY = original;
    }
  });
});
