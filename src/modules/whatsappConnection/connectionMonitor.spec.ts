/// <reference types="vitest/globals" />
const m = vi.hoisted(() => ({
  state: vi.fn(),
  shops: vi.fn(),
  users: vi.fn(),
  email: vi.fn(),
  push: vi.fn(),
  bot: vi.fn(),
  streaks: new Map<string, number>(),
}));

vi.mock("@/libs/prismaClient", () => ({
  prisma: { barbershop: { findMany: m.shops }, user: { findMany: m.users } },
}));
vi.mock("@/shared/services/humanPause", () => ({
  countStreak: async (key: string, hit: boolean) => {
    const next = hit ? (m.streaks.get(key) ?? 0) + 1 : 0;
    m.streaks.set(key, next);
    return next;
  },
}));
vi.mock("@/shared/services/evolutionApiService", () => ({ fetchEvolutionConnectionStateStrict: m.state }));
vi.mock("@/shared/infra/queue", () => ({ enqueueEmail: m.email }));
vi.mock("@/modules/notifications/services/pushNotificationService", () => ({ sendPushToBarbershop: m.push }));
vi.mock("@/modules/whatsappOwnerBot/ownerAlertSender", () => ({ queueOwnerAlert: m.bot }));
vi.mock("@/modules/financial/ledger/shopTime", () => ({
  getShopTimezone: vi.fn().mockResolvedValue("America/Sao_Paulo"),
}));

import { checkPlatformConnection, checkShopConnections } from "./connectionMonitor";

const noon = new Date("2026-12-22T15:00:00Z");
const night = new Date("2026-12-22T05:00:00Z");

describe("monitor de conexão do WhatsApp", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.streaks.clear();
    m.shops.mockResolvedValue([{ id: "s1", name: "Studio", evolutionInstanceName: "shop-s1" }]);
    m.users.mockResolvedValue([{ email: "dono@exemplo.com", name: "Ana" }]);
    m.state.mockResolvedValue("close");
    m.push.mockResolvedValue({});
    m.bot.mockResolvedValue(1);
  });

  it("avisa o dono nos três canais só na segunda falha, uma vez", async () => {
    for (let i = 0; i < 5; i += 1) await checkShopConnections(noon);
    expect(m.push).toHaveBeenCalledTimes(1);
    expect(m.bot).toHaveBeenCalledTimes(1);
    expect(m.email).toHaveBeenCalledTimes(1);
  });

  it("volta a avisar se cair de novo depois de reconectar", async () => {
    await checkShopConnections(noon);
    await checkShopConnections(noon);
    m.state.mockResolvedValue("open");
    await checkShopConnections(noon);
    m.state.mockResolvedValue("close");
    await checkShopConnections(noon);
    await checkShopConnections(noon);
    expect(m.push).toHaveBeenCalledTimes(2);
  });

  it("não avisa o salão de madrugada nem quando a Evolution não responde", async () => {
    await checkShopConnections(night);
    await checkShopConnections(night);
    m.state.mockRejectedValue(new Error("timeout"));
    await checkShopConnections(noon);
    await checkShopConnections(noon);
    expect(m.push).not.toHaveBeenCalled();
  });

  it("avisa o administrador quando o robô cai, a qualquer hora", async () => {
    vi.stubEnv("EVOLUTION_INSTANCE_NAME", "gestor");
    expect(await checkPlatformConnection(night)).toBe(false);
    expect(await checkPlatformConnection(night)).toBe(true);
    expect(await checkPlatformConnection(night)).toBe(false);
    expect(m.email).toHaveBeenCalledTimes(1);
    vi.unstubAllEnvs();
  });
});
