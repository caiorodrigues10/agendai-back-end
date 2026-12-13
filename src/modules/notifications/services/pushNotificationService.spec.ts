/// <reference types="vitest/globals" />

const mocks = vi.hoisted(() => ({
  sendNotification: vi.fn(),
  setVapidDetails: vi.fn(),
  findMany: vi.fn(),
  updateMany: vi.fn(),
  deleteMany: vi.fn(),
}));

vi.mock("web-push", () => ({
  default: { sendNotification: mocks.sendNotification, setVapidDetails: mocks.setVapidDetails },
}));
vi.mock("@/libs/prismaClient", () => ({
  prisma: {
    user: { findMany: vi.fn(async () => [{ id: "owner", role: "OWNER", barbershopId: "shop" }]) },
    pushSubscription: {
      findMany: mocks.findMany,
      updateMany: mocks.updateMany,
      deleteMany: mocks.deleteMany,
    },
  },
}));

import {
  getPushPublicKey,
  resetPushConfigForTests,
  sendPushToBarbershop,
} from "./pushNotificationService";

const updatedAt = new Date();
const sub = (id: string) => ({
  id, userId: "owner", updatedAt, endpoint: `https://fcm.googleapis.com/fcm/send/${id}`, p256dh: "p", auth: "a",
});

describe("pushNotificationService", () => {
  beforeEach(() => {
    resetPushConfigForTests();
    process.env.VAPID_SUBJECT = "mailto:t@example.com";
    process.env.VAPID_PUBLIC_KEY = "pub";
    process.env.VAPID_PRIVATE_KEY = "priv";
    mocks.updateMany.mockResolvedValue({ count: 0 });
    mocks.deleteMany.mockResolvedValue({ count: 1 });
  });

  afterEach(() => {
    delete process.env.VAPID_SUBJECT;
    delete process.env.VAPID_PUBLIC_KEY;
    delete process.env.VAPID_PRIVATE_KEY;
  });

  it("sem VAPID configurado não consulta o banco e retorna skipped", async () => {
    delete process.env.VAPID_PRIVATE_KEY;
    const result = await sendPushToBarbershop("shop", { title: "t", body: "b" });
    expect(result).toEqual({ sent: 0, failed: 0, removed: 0, skipped: true });
    expect(mocks.findMany).not.toHaveBeenCalled();
  });

  it("VAPID malformado não lança: vira skipped", async () => {
    mocks.setVapidDetails.mockImplementationOnce(() => {
      throw new Error("bad key");
    });
    await expect(sendPushToBarbershop("shop", { title: "t", body: "b" })).resolves.toMatchObject({ skipped: true });
  });

  it("envia para todos os aparelhos com TTL e urgency, e registra lastUsedAt", async () => {
    mocks.findMany.mockResolvedValue([sub("1"), sub("2")]);
    mocks.sendNotification.mockResolvedValue({});
    const result = await sendPushToBarbershop("shop", { title: "Novo", body: "Oi" }, { urgency: "high" });
    expect(result).toMatchObject({ sent: 2, failed: 0, removed: 0, skipped: false });
    expect(mocks.sendNotification).toHaveBeenCalledTimes(2);
    expect(mocks.sendNotification.mock.calls[0][2]).toMatchObject({ TTL: 86400, urgency: "high", timeout: 10_000 });
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: { OR: [{ id: "1", updatedAt }, { id: "2", updatedAt }] },
      data: { lastUsedAt: expect.any(Date) },
    });
  });

  it("remove assinaturas expiradas (404/410) e mantém as com falha transitória", async () => {
    mocks.findMany.mockResolvedValue([sub("ok"), sub("gone"), sub("flaky")]);
    mocks.sendNotification
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce({ statusCode: 410 })
      .mockRejectedValueOnce({ statusCode: 500 });
    const result = await sendPushToBarbershop("shop", { title: "t", body: "b" });
    expect(result).toMatchObject({ sent: 1, failed: 2, removed: 1 });
    expect(mocks.deleteMany).toHaveBeenCalledWith({ where: { OR: [{ id: "gone", updatedAt }] } });
  });

  it("excludeUserId filtra no banco", async () => {
    mocks.findMany.mockResolvedValue([]);
    await sendPushToBarbershop("shop", { title: "t", body: "b" }, { excludeUserId: "u1" });
    expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { barbershopId: "shop", userId: { not: "u1" } } }));
  });

  it("erro do banco não propaga", async () => {
    mocks.findMany.mockRejectedValue(new Error("db down"));
    await expect(sendPushToBarbershop("shop", { title: "t", body: "b" })).resolves.toMatchObject({ skipped: true });
  });

  it("getPushPublicKey devolve null quando vazio", () => {
    process.env.VAPID_PUBLIC_KEY = "";
    expect(getPushPublicKey()).toBeNull();
  });
});
