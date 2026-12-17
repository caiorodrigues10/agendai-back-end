import { expect, it, vi } from "vitest";

it("compartilha o limite entre jobs e libera a vaga após falha", async () => {
  vi.stubEnv("WORKER_TOTAL_CONCURRENCY", "1");
  vi.resetModules();
  try {
    const { runWorkerJob } = await import("./workerConcurrency");
    const { getCorrelationId } = await import("@/shared/utils/correlationContext");
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const first = runWorkerJob("first-job", async () => {
      await gate;
      throw new Error("job failed");
    });
    const firstResult = expect(first).rejects.toThrow("job failed");
    const secondTask = vi.fn(async () => getCorrelationId());
    const second = runWorkerJob("second-job", secondTask);
    expect(secondTask).not.toHaveBeenCalled();
    release();
    await firstResult;
    await expect(second).resolves.toBe("second-job");
    expect(getCorrelationId()).toBeUndefined();
  } finally {
    vi.unstubAllEnvs();
  }
});
