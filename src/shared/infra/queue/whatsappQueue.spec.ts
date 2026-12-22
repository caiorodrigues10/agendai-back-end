/// <reference types="vitest/globals" />

/**
 * Contrato do produtor de WhatsApp.
 *
 * O ledger de notificações pode operar em três modos. O modo legado ainda
 * usa o BullMQ; o shadow grava no ledger e também envia pela fila; o modo
 * ativo usa somente o ledger. A mesma chave de deduplicação precisa chegar
 * intacta aos dois produtores.
 */

const mocks = vi.hoisted(() => ({
  add: vi.fn(),
  getMode: vi.fn(),
  scheduleNotification: vi.fn(),
  isBlocked: vi.fn(),
}));

vi.mock("bullmq", () => ({
  Queue: class {
    add(...args: unknown[]) {
      return mocks.add(...args);
    }
  },
  QueueEvents: class {},
}));

vi.mock("./redisConnection", () => ({
  getRedisConnection: () => ({}),
}));

vi.mock("./whatsappWorker", () => ({
  ensureWhatsAppWorker: vi.fn(async () => undefined),
}));

vi.mock("@/modules/notifications/services/notificationDeliveryService", () => ({
  getNotificationV2Mode: () => mocks.getMode(),
  scheduleNotification: (input: unknown) => mocks.scheduleNotification(input),
  isBlockedByPreference: (input: unknown) => mocks.isBlocked(input),
}));

import { enqueueWhatsApp, type WhatsAppJobData } from "./whatsappQueue";

const DATA: WhatsAppJobData = {
  phone: "5511999999999",
  message: "Mensagem de teste",
  instanceName: "shop-instance",
  deduplicationKey: "ownerbot:operation:123",
  notificationType: "MANUAL",
  barbershopId: "shop-1",
};

describe("enqueueWhatsApp — modos e deduplicação", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // O guard de VITEST aborta o enqueue em unit tests; aqui queremos exercitá-lo.
    vi.stubEnv("VITEST", "");
    mocks.getMode.mockReturnValue("disabled");
    mocks.add.mockResolvedValue({ id: "job-1" });
    mocks.scheduleNotification.mockResolvedValue({
      id: "delivery-1",
      status: "QUEUED",
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("no modo disabled envia pela fila sem gravar no ledger", async () => {
    await enqueueWhatsApp(DATA);

    expect(mocks.scheduleNotification).not.toHaveBeenCalled();
    expect(mocks.add).toHaveBeenCalledTimes(1);
    expect(mocks.add).toHaveBeenCalledWith(
      "send",
      expect.objectContaining({
        phone: DATA.phone,
        deduplicationKey: DATA.deduplicationKey,
      }),
      { jobId: "ownerbot-operation-123" }
    );
  });

  it("no modo shadow grava no ledger e também envia pela fila", async () => {
    mocks.getMode.mockReturnValue("shadow");

    await enqueueWhatsApp(DATA);

    expect(mocks.scheduleNotification).toHaveBeenCalledTimes(1);
    expect(mocks.scheduleNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: DATA.deduplicationKey,
        destination: DATA.phone,
      })
    );
    expect(mocks.add).toHaveBeenCalledTimes(1);
  });

  it("no modo shadow uma falha do ledger não impede o envio legado", async () => {
    mocks.getMode.mockReturnValue("shadow");
    mocks.scheduleNotification.mockRejectedValueOnce(new Error("ledger indisponível"));

    await expect(enqueueWhatsApp(DATA)).resolves.toBeUndefined();

    expect(mocks.add).toHaveBeenCalledTimes(1);
  });

  it("no modo active grava somente no ledger e devolve o estado da entrega", async () => {
    mocks.getMode.mockReturnValue("active");

    await expect(enqueueWhatsApp(DATA)).resolves.toEqual({
      deliveryId: "delivery-1",
      status: "QUEUED",
    });

    expect(mocks.scheduleNotification).toHaveBeenCalledTimes(1);
    expect(mocks.add).not.toHaveBeenCalled();
  });

  it("preserva SKIPPED para o chamador não anunciar uma mensagem bloqueada", async () => {
    mocks.getMode.mockReturnValue("active");
    mocks.scheduleNotification.mockResolvedValueOnce({
      id: "delivery-2",
      status: "SKIPPED",
    });

    await expect(enqueueWhatsApp(DATA)).resolves.toEqual({
      deliveryId: "delivery-2",
      status: "SKIPPED",
    });
  });

  it("mantém a mesma chave de deduplicação em novas tentativas", async () => {
    mocks.getMode.mockReturnValue("disabled");

    await enqueueWhatsApp(DATA);
    await enqueueWhatsApp(DATA);

    expect(mocks.add).toHaveBeenCalledTimes(2);
    const firstOptions = mocks.add.mock.calls[0]?.[2];
    const secondOptions = mocks.add.mock.calls[1]?.[2];
    expect(firstOptions).toEqual({ jobId: "ownerbot-operation-123" });
    expect(secondOptions).toEqual(firstOptions);
  });
});

describe("enqueueWhatsApp — preferência no modo legado", () => {
  it("não enfileira quando o salão desligou o aviso ou o cliente saiu", async () => {
    vi.stubEnv("VITEST", "");
    vi.clearAllMocks();
    mocks.getMode.mockReturnValue("disabled");
    mocks.isBlocked.mockResolvedValue(true);

    await expect(enqueueWhatsApp({ ...DATA, barbershopId: "shop-1" })).resolves.toEqual({
      status: "SKIPPED",
    });
    expect(mocks.add).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });
});
