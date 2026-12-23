import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ exec: vi.fn(), query: vi.fn() }));
vi.mock("@/libs/prismaClient", () => ({ prisma: { $executeRaw: db.exec, $queryRaw: db.query } }));

async function setup(state?: string) {
  vi.resetModules();
  const mod = await import("./inboundMessages");
  await mod.saveInbound("owner-bot", "j1", { text: "oi" });
  const payload = db.exec.mock.calls[0][3] as string;
  db.query.mockResolvedValue([
    { jobId: "j1", queue: "owner-bot", payload, createdAt: new Date(Date.now() - 5 * 60_000) },
  ]);
  const remove = vi.fn();
  const target = {
    getJob: vi.fn(async () => (state ? { getState: async () => state, remove } : undefined)),
    add: vi.fn(),
  };
  return { mod, target, remove, payload, targets: { "owner-bot": target, "whatsapp-ai": target } };
}

describe("recuperação de mensagens", () => {
  beforeEach(() => vi.clearAllMocks());

  it("guarda cifrado e reenfileira quando o job sumiu", async () => {
    const { mod, target, targets, payload } = await setup();
    expect(payload).not.toContain("oi\"");
    await mod.sweepInbound(targets);
    expect(target.add).toHaveBeenCalledWith({ text: "oi" }, "j1");
  });

  it("não duplica job que ainda está na fila", async () => {
    const { mod, target, targets } = await setup("waiting");
    await mod.sweepInbound(targets);
    expect(target.add).not.toHaveBeenCalled();
  });

  it("troca o job que falhou", async () => {
    const { mod, target, targets, remove } = await setup("failed");
    await mod.sweepInbound(targets);
    expect(remove).toHaveBeenCalled();
    expect(target.add).toHaveBeenCalled();
  });

  it("para de consultar o banco sem pendências", async () => {
    const { mod, targets } = await setup();
    db.query.mockResolvedValue([]);
    await mod.sweepInbound(targets);
    await mod.sweepInbound(targets);
    expect(db.query).toHaveBeenCalledTimes(1);
  });
});
