import { beforeEach, describe, expect, it, vi } from "vitest";

const enqueue = vi.hoisted(() => vi.fn());
const openState = vi.hoisted(() => vi.fn());
vi.mock("@/shared/infra/queue/ownerBotQueue", () => ({ enqueueOwnerBotMessage: enqueue }));
vi.mock("@/shared/services/platformWhatsAppSettings", () => ({
  getPlatformWhatsAppSettings: async () => ({ ownerBotGloballyEnabled: true }),
}));
vi.mock("@/shared/services/evolutionWebhook", () => ({
  parseEvolutionWebhook: () => ({ type: "MESSAGE", instanceName: "shop-b1", phone: "55", text: "menu", messageId: "1" }),
}));
vi.mock("@/modules/barbershops/utils/getShopOpenState", () => ({ getShopOpenState: openState }));
vi.mock("./salonBot", () => ({ findSalonScope: async () => ({ barbershopId: "b1", role: "owner" }) }));

import { routeToSalonBot } from "./salonBotRouter";

describe("bot do salão e expediente", () => {
  beforeEach(() => enqueue.mockReset());

  it("responde com o salão aberto", async () => {
    openState.mockResolvedValue({ open: true });
    expect(await routeToSalonBot({})).toBe(true);
    expect(enqueue).toHaveBeenCalledOnce();
  });

  it("fica mudo com o salão fechado", async () => {
    openState.mockResolvedValue({ open: false });
    expect(await routeToSalonBot({})).toBe(true);
    expect(enqueue).not.toHaveBeenCalled();
  });
});
