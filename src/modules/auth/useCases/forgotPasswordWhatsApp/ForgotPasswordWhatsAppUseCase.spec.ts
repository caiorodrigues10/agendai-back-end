/// <reference types="vitest/globals" />

const store = new Map<string, string>();
const redis = {
  incr: async (k: string) => {
    const n = Number(store.get(k) ?? 0) + 1;
    store.set(k, String(n));
    return n;
  },
  expire: async () => 1,
  set: async (k: string, v: string) => {
    store.set(k, v);
    return "OK";
  },
  get: async (k: string) => store.get(k) ?? null,
  del: async (k: string) => (store.delete(k) ? 1 : 0),
};
const mocks = vi.hoisted(() => ({ findUser: vi.fn(), send: vi.fn(), shop: vi.fn() }));

vi.mock("@/shared/infra/queue/redisConnection", () => ({ getRedisConnection: () => redis }));
vi.mock("@/libs/prismaClient", () => ({ prisma: { barbershop: { findUnique: mocks.shop } } }));
vi.mock("@/modules/auth/infra/persistence/forgotPasswordRepository", () => ({
  forgotPasswordRepository: {
    findUser: mocks.findUser,
    updateAllPasswordResetToken: vi.fn(),
    createPasswordResetTokenForResetRequest: vi.fn(),
  },
}));
vi.mock("@/shared/services/accessLogService", () => ({ logAccess: vi.fn() }));
vi.mock("@/shared/services/evolutionApiService", () => ({
  sendWhatsAppMessageDetailed: mocks.send,
  normalizeWhatsAppPhone: (p: string) => {
    const d = p.replace(/\D/g, "");
    return d && d.length <= 11 ? `55${d}` : d;
  },
}));

import { ForgotPasswordWhatsAppUseCase } from "./ForgotPasswordWhatsAppUseCase";

const user = {
  id: "u1",
  name: "Ana Souza",
  email: "ana@x.com",
  active: true,
  role: "OWNER",
  phone: "11999990000",
  barbershopId: "s",
};

const shop = {
  whatsapp: "11988881111",
  extraWhatsappNumbers: [
    { normalizedPhone: "5511977772222", disconnectedAt: null },
    { normalizedPhone: "5511966663333", disconnectedAt: new Date() },
  ],
};

describe("ForgotPasswordWhatsAppUseCase", () => {
  const useCase = new ForgotPasswordWhatsAppUseCase();

  beforeEach(() => {
    store.clear();
    vi.clearAllMocks();
    mocks.findUser.mockResolvedValue(user);
    mocks.send.mockResolvedValue({ ok: true });
    mocks.shop.mockResolvedValue(shop);
  });

  const sentCode = () => /\d{6}/.exec(mocks.send.mock.calls[0][1] as string)![0];

  it("troca o código por um token, uma única vez", async () => {
    await useCase.request("ana@x.com", "ip");
    const code = sentCode();
    expect((await useCase.confirm("ana@x.com", code)).resetToken).toHaveLength(64);
    await expect(useCase.confirm("ana@x.com", code)).rejects.toThrow("inválido");
  });

  it("bloqueia depois de 5 tentativas erradas", async () => {
    await useCase.request("ana@x.com", "ip");
    const code = sentCode();
    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) await expect(useCase.confirm("ana@x.com", wrong)).rejects.toThrow();
    await expect(useCase.confirm("ana@x.com", code)).rejects.toThrow("Muitas tentativas");
  });

  it("não usa o número do salão para funcionário", async () => {
    mocks.findUser.mockResolvedValue({ ...user, role: "EMPLOYEE", phone: null });
    expect((await useCase.numbers("ana@x.com")).numbers).toEqual([]);
    await useCase.request("ana@x.com", "ip");
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("lista mascarada: conta, principal e extras conectados", async () => {
    const { numbers } = await useCase.numbers("ana@x.com");
    expect(numbers.map((n) => [n.kind, n.masked])).toEqual([
      ["account", "(••) •••••-0000"],
      ["main", "(••) •••••-1111"],
      ["extra", "(••) •••••-2222"],
    ]);
    expect(JSON.stringify(numbers)).not.toContain("97777");
  });

  it("envia para o número escolhido", async () => {
    const { numbers } = await useCase.numbers("ana@x.com");
    await useCase.request("ana@x.com", "ip", numbers[2].id);
    expect(mocks.send.mock.calls[0][0]).toBe("5511977772222");
  });

  it("recusa id desconhecido e número removido depois da listagem", async () => {
    const { numbers } = await useCase.numbers("ana@x.com");
    await expect(useCase.request("ana@x.com", "ip", "outro")).rejects.toThrow("expirou");
    mocks.shop.mockResolvedValue({ ...shop, extraWhatsappNumbers: [] });
    await expect(useCase.request("ana@x.com", "ip", numbers[2].id)).rejects.toThrow("expirou");
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("conta inexistente ou administrador não tem números", async () => {
    mocks.findUser.mockResolvedValue(null);
    expect((await useCase.numbers("x@x.com")).numbers).toEqual([]);
    mocks.findUser.mockResolvedValue({ ...user, role: "MASTER_ADMIN" });
    expect((await useCase.numbers("ana@x.com")).numbers).toEqual([]);
  });
});
