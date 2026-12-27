import { beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => new Map<string, string>());
const redis = vi.hoisted(() => ({
  get: async (k: string) => store.get(k) ?? null,
  set: async (k: string, v: string, ...args: unknown[]) => {
    if (args.includes("NX") && store.has(k)) return null;
    store.set(k, v);
    return "OK";
  },
  del: async (k: string) => void store.delete(k),
}));
const execute = vi.hoisted(() => vi.fn(async (_m: { text: string }) => ({ action: "replied" })));
const lastSentId = vi.hoisted(() => vi.fn(async (): Promise<string | null> => null));
vi.mock("./recentSends", () => ({ lastSentId }));
const provider = vi.hoisted(() => ({
  hasStoredMessage: vi.fn(async () => false),
  getInstanceStatus: async () => ({ state: "open" }),
  findMessages: vi.fn(),
}));
vi.mock("@/shared/infra/queue/redisConnection", () => ({ getRedisConnection: () => redis }));
vi.mock("tsyringe", async (original) => ({
  ...(await original<typeof import("tsyringe")>()),
  container: { resolve: (token: unknown) => (typeof token === "string" ? provider : { execute }) },
}));
vi.mock("../useCases/HandleOutreachInboundUseCase", () => ({ HandleOutreachInboundUseCase: class {} }));

import { listHealth } from "./health";
import { recoverLostReplies } from "./inboundRecovery";

const record = (id: string, phone: string, text: string, at: number) => ({
  key: { id, remoteJid: `${phone}@s.whatsapp.net`, fromMe: false },
  message: { conversation: text },
  messageTimestamp: at,
});

describe("respostas perdidas", () => {
  beforeEach(() => {
    store.clear();
    execute.mockClear();
    vi.stubEnv("EVOLUTION_OUTREACH_INSTANCE_NAME", "divulgacao");
  });

  it("começa do zero, respeita o SAIR e não repete", async () => {
    provider.findMessages.mockResolvedValue({
      truncated: false,
      records: [
        record("1", "5511911111111", "quero", 100),
        record("2", "5511911111111", "SAIR", 200),
        record("3", "5511922222222", "quero", 150),
      ],
    });
    expect(await recoverLostReplies()).toBe(0);
    expect(execute).not.toHaveBeenCalled();
    expect(await recoverLostReplies()).toBe(2);
    expect(execute.mock.calls.map(([m]) => m.text)).toEqual(["quero", "SAIR"]);
    expect(await recoverLostReplies()).toBe(0);
  });

  it("volta dias atrás sem responder sozinho quem já esperou demais", async () => {
    const now = Date.now();
    store.set("outreach:recovery-cursor:divulgacao", String(now - 3 * 86_400_000));
    const at = Math.floor((now - 2 * 86_400_000) / 1000);
    provider.findMessages.mockReset();
    provider.findMessages.mockResolvedValue({ truncated: false, records: [record("9", "5511933333333", "quero", at)] });
    expect(await recoverLostReplies(now)).toBe(1);
    expect(provider.findMessages.mock.calls.length).toBeGreaterThan(1);
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ noFollowUp: true }));
  });

  it("avisa quando a Evolution não guarda as mensagens", async () => {
    lastSentId.mockResolvedValueOnce("enviado-1");
    await recoverLostReplies();
    expect((await listHealth())[0]?.message).toContain("não está guardando");
  });
});
