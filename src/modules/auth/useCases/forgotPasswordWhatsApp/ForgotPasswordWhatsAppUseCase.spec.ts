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
vi.mock("@/shared/services/evolutionApiService", () => ({ sendWhatsAppMessageDetailed: mocks.send }));

import { ForgotPasswordWhatsAppUseCase } from "./ForgotPasswordWhatsAppUseCase";

const user = { name: "Ana Souza", email: "ana@x.com", active: true, role: "OWNER", phone: "11999990000" };

describe("ForgotPasswordWhatsAppUseCase", () => {
  const useCase = new ForgotPasswordWhatsAppUseCase();

  beforeEach(() => {
    store.clear();
    vi.clearAllMocks();
    mocks.findUser.mockResolvedValue(user);
    mocks.send.mockResolvedValue({ ok: true });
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
    mocks.findUser.mockResolvedValue({ ...user, role: "EMPLOYEE", phone: null, barbershopId: "s" });
    await useCase.request("ana@x.com", "ip");
    expect(mocks.shop).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
  });
});
