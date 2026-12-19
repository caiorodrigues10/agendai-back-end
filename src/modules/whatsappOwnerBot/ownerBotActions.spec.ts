/// <reference types="vitest/globals" />

const mocks = vi.hoisted(() => ({
  enqueueWhatsApp: vi.fn(),
  createCampaign: vi.fn(),
  updateCampaign: vi.fn(),
}));

vi.mock("@/shared/infra/queue/whatsappQueue", () => ({
  enqueueWhatsApp: (...args: unknown[]) => mocks.enqueueWhatsApp(...args),
}));

vi.mock("./ownerBotRepository", () => ({
  OwnerBotRepository: class {
    createCampaign = mocks.createCampaign;
    updateCampaign = mocks.updateCampaign;
  },
}));

vi.mock("@/shared/segments/segmentCache", () => ({
  getBusinessSegment: vi.fn(async () => "BARBERSHOP"),
}));

import { createOwnerBotActions } from "./ownerBotActions";

describe("OwnerBotActions.sendToShopClient", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createCampaign.mockResolvedValue({ id: "campaign-1" });
    mocks.updateCampaign.mockResolvedValue(undefined);
  });

  it(" agenda a mensagem idempotente com a instância e os metadados do salão", async () => {
    mocks.enqueueWhatsApp.mockResolvedValueOnce({ deliveryId: "delivery-1", status: "QUEUED" });
    const actions = createOwnerBotActions();
    actions.shopInstanceName = vi.fn(async () => "shop-instance");

    const result = await actions.sendToShopClient("shop-1", "5511999999999", "Mensagem de teste", {
      clientId: "client-1",
      idempotencyKey: "11111111-1111-4111-8111-111111111111",
      type: "REVIEW_REQUESTED",
    });

    expect(result).toEqual({ ok: true });
    expect(mocks.enqueueWhatsApp).toHaveBeenCalledWith({
      phone: "5511999999999",
      message: "Mensagem de teste",
      instanceName: "shop-instance",
      deduplicationKey: "11111111-1111-4111-8111-111111111111",
      notificationType: "REVIEW_REQUESTED",
      barbershopId: "shop-1",
      clientId: "client-1",
      sourceType: "OWNER_BOT",
      sourceId: "11111111-1111-4111-8111-111111111111",
    });
  });

  it("não anuncia sucesso quando a entrega é ignorada", async () => {
    mocks.enqueueWhatsApp.mockResolvedValueOnce({ deliveryId: "delivery-2", status: "SKIPPED" });
    const actions = createOwnerBotActions();
    actions.shopInstanceName = vi.fn(async () => "shop-instance");

    const result = await actions.sendToShopClient("shop-1", "5511999999999", "Mensagem de teste", {
      idempotencyKey: "operation-1",
    });

    expect(result).toEqual({
      ok: false,
      error: "Não consegui enviar a mensagem agora.",
    });
  });

  it("não anuncia sucesso quando a entrega falha", async () => {
    mocks.enqueueWhatsApp.mockResolvedValueOnce({ deliveryId: "delivery-3", status: "FAILED" });
    const actions = createOwnerBotActions();
    actions.shopInstanceName = vi.fn(async () => "shop-instance");

    const result = await actions.sendToShopClient("shop-1", "5511999999999", "Mensagem de teste", {
      idempotencyKey: "operation-1",
    });

    expect(result).toEqual({
      ok: false,
      error: "Não consegui enviar a mensagem agora.",
    });
  });

  it("não expõe detalhes do provedor quando o enfileiramento falha", async () => {
    mocks.enqueueWhatsApp.mockRejectedValueOnce(
      new Error("falha interna com 5511999999999 e segredo-do-provedor")
    );
    const actions = createOwnerBotActions();
    actions.shopInstanceName = vi.fn(async () => "shop-instance");

    const result = await actions.sendToShopClient("shop-1", "5511999999999", "Mensagem de teste", {
      idempotencyKey: "operation-1",
    });

    expect(result).toEqual({
      ok: false,
      error: "Não consegui enviar a mensagem agora.",
    });
    expect(JSON.stringify(result)).not.toContain("segredo-do-provedor");
  });
});

describe("OwnerBotActions.sendCampaignToClients", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createCampaign.mockResolvedValue({ id: "campaign-1" });
    mocks.updateCampaign.mockResolvedValue(undefined);
  });

  it("persiste como agendada, sem afirmar entrega do provedor", async () => {
    mocks.enqueueWhatsApp.mockResolvedValueOnce({ deliveryId: "delivery-1", status: "QUEUED" });
    const actions = createOwnerBotActions();
    actions.shopInstanceName = vi.fn(async () => "shop-instance");
    actions.shopTimezone = vi.fn(async () => "America/Sao_Paulo");

    const result = await actions.sendCampaignToClients(
      "shop-1",
      [{ phone: "5511999999999", name: "Maria" }],
      "Mensagem de campanha",
      { type: "CAMPAIGN" }
    );

    expect(result).toEqual({ sent: 1, failed: 0, skipped: 0 });
    expect(mocks.updateCampaign).toHaveBeenCalledWith("campaign-1", {
      status: "QUEUED",
      sentCount: 1,
    });
    expect(mocks.enqueueWhatsApp).toHaveBeenCalledWith(
      expect.objectContaining({
        barbershopId: "shop-1",
        notificationType: "CRM_CAMPAIGN",
        sourceType: "OWNER_BOT_CAMPAIGN",
        sourceId: "campaign-1",
      })
    );
  });

  it("conta FAILED como falha e preserva a operação para retry", async () => {
    mocks.enqueueWhatsApp.mockResolvedValueOnce({ deliveryId: "delivery-2", status: "FAILED" });
    const actions = createOwnerBotActions();
    actions.shopInstanceName = vi.fn(async () => "shop-instance");
    actions.shopTimezone = vi.fn(async () => "America/Sao_Paulo");

    await expect(
      actions.sendCampaignToClients(
        "shop-1",
        [{ phone: "5511999999999", name: "Maria" }],
        "Mensagem de campanha",
        { type: "CAMPAIGN" }
      )
    ).rejects.toMatchObject({ statusCode: 503 });

    expect(mocks.updateCampaign).toHaveBeenCalledWith("campaign-1", {
      status: "FAILED",
      sentCount: 0,
    });
  });

  it("persiste uma campanha parcialmente aceita sem afirmar entrega", async () => {
    mocks.enqueueWhatsApp
      .mockResolvedValueOnce({ deliveryId: "delivery-3", status: "QUEUED" })
      .mockResolvedValueOnce({ deliveryId: "delivery-4", status: "FAILED" });
    const actions = createOwnerBotActions();
    actions.shopInstanceName = vi.fn(async () => "shop-instance");
    actions.shopTimezone = vi.fn(async () => "America/Sao_Paulo");

    await expect(
      actions.sendCampaignToClients(
        "shop-1",
        [
          { phone: "5511999999999", name: "Maria" },
          { phone: "5511888888888", name: "João" },
        ],
        "Mensagem de campanha",
        { type: "CAMPAIGN" }
      )
    ).rejects.toMatchObject({ statusCode: 503 });

    expect(mocks.updateCampaign).toHaveBeenCalledWith("campaign-1", {
      status: "PARTIAL",
      sentCount: 1,
    });
  });

  it("conta SKIPPED como ignorado sem marcar a campanha como enviada", async () => {
    mocks.enqueueWhatsApp.mockResolvedValueOnce({ deliveryId: "delivery-3", status: "SKIPPED" });
    const actions = createOwnerBotActions();
    actions.shopInstanceName = vi.fn(async () => "shop-instance");
    actions.shopTimezone = vi.fn(async () => "America/Sao_Paulo");

    const result = await actions.sendCampaignToClients(
      "shop-1",
      [{ phone: "5511999999999", name: "Maria" }],
      "Mensagem de campanha",
      { type: "CAMPAIGN" }
    );

    expect(result).toEqual({ sent: 0, failed: 0, skipped: 1 });
    expect(mocks.updateCampaign).toHaveBeenCalledWith("campaign-1", {
      status: "SKIPPED",
      sentCount: 0,
    });
  });
});
