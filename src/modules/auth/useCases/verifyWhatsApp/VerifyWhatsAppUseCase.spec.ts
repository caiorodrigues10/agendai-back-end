import { beforeEach, describe, expect, it, vi } from "vitest";

const store = new Map<string, string>();
const redis = {
  set: vi.fn(async (k: string, v: string, ...a: unknown[]) => (a.includes("NX") && store.has(k) ? null : (store.set(k, v), "OK"))),
  get: vi.fn(async (k: string) => store.get(k) ?? null),
  del: vi.fn(async (...ks: string[]) => ks.forEach((k) => store.delete(k))),
  incr: vi.fn(async (k: string) => { const n = Number(store.get(k) ?? 0) + 1; store.set(k, String(n)); return n; }),
  expire: vi.fn(),
};
const send = vi.fn();
const update = vi.fn();
vi.mock("@/shared/infra/queue/redisConnection", () => ({ getApiRedisConnection: () => redis }));
vi.mock("@/shared/services/evolutionApiService", () => ({
  sendWhatsAppMessageDetailed: (...a: unknown[]) => send(...a),
  normalizeWhatsAppPhone: (p: string) => {
    const d = p.replace(/\D/g, "");
    return d && d.length <= 11 ? `55${d}` : d;
  },
}));
vi.mock("@/libs/prismaExtensions", () => ({ rlsTransaction: (fn: (tx: unknown) => unknown) => fn({ user: { update } }) }));
vi.mock("@/libs/prismaClient", () => ({
  prisma: {
    user: { findUnique: async () => ({ id: "u1", name: "Ana Souza", role: "OWNER", phone: null, emailVerified: false, barbershopId: "s" }) },
    barbershop: {
      findUnique: async () => ({
        whatsapp: "11999990000",
        extraWhatsappNumbers: [{ normalizedPhone: "5511977772222", disconnectedAt: null }],
      }),
    },
  },
}));

import { VerifyWhatsAppUseCase } from "./VerifyWhatsAppUseCase";

const sentCode = () => String(send.mock.calls[0][1]).match(/\*(\d{6})\*/)![1];

describe("VerifyWhatsAppUseCase", () => {
  beforeEach(() => { store.clear(); send.mockReset().mockResolvedValue({ ok: true }); update.mockReset(); });

  it("envia pelo bot da plataforma e confirma o código", async () => {
    const useCase = new VerifyWhatsAppUseCase();
    await expect(useCase.send("u1")).resolves.toMatchObject({ phoneHint: "final 0000" });
    expect(send).toHaveBeenCalledWith("5511999990000", expect.stringContaining("Oi, Ana"), { platform: true });
    await useCase.confirm("u1", sentCode());
    expect(update).toHaveBeenCalled();
  });

  it("lista os números e envia para o escolhido", async () => {
    const useCase = new VerifyWhatsAppUseCase();
    const { numbers } = await useCase.numbers("u1");
    expect(numbers.map((n) => n.kind)).toEqual(["main", "extra"]);
    await useCase.send("u1", numbers[1].id);
    expect(send.mock.calls[0][0]).toBe("5511977772222");
  });

  it("recusa número que não é da conta", async () => {
    await expect(new VerifyWhatsAppUseCase().send("u1", "outro")).rejects.toThrow("disponível");
    expect(send).not.toHaveBeenCalled();
  });

  it("bloqueia reenvio imediato e excesso de tentativas", async () => {
    const useCase = new VerifyWhatsAppUseCase();
    await useCase.send("u1");
    await expect(useCase.send("u1")).rejects.toThrow("Aguarde");
    const wrong = sentCode() === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) await expect(useCase.confirm("u1", wrong)).rejects.toThrow("incorreto");
    await expect(useCase.confirm("u1", sentCode())).rejects.toThrow("Muitas");
    expect(update).not.toHaveBeenCalled();
  });
});
