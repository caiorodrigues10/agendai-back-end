import "reflect-metadata";
import Fastify from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";
import { notificationsRoutes } from "@/shared/infra/http/routes/notifications.routes";
import { sendPushToBarbershop } from "./pushNotificationService";

const mocks = vi.hoisted(() => ({
  user: { id: "owner", role: "OWNER", barbershopId: "shop" },
  subscriptions: {
    findMany: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn(), upsert: vi.fn(),
  },
  preferences: { findMany: vi.fn(), upsert: vi.fn() },
  deliveries: { findMany: vi.fn(), count: vi.fn() },
  send: vi.fn(),
  accounts: vi.fn(),
  access: vi.fn(),
}));
vi.mock("@/libs/prismaClient", () => ({
  prisma: {
    user: { findMany: mocks.accounts },
    pushSubscription: mocks.subscriptions,
    notificationPreference: mocks.preferences,
    notificationDelivery: mocks.deliveries,
    $transaction: (run: (tx: unknown) => Promise<unknown>) => run({
      pushSubscription: mocks.subscriptions,
      notificationPreference: mocks.preferences,
    }),
  },
}));
vi.mock("@/shared/utils/organizationAccess", () => ({ resolveOrgAccessToBarbershop: mocks.access }));
vi.mock("web-push", () => ({ default: { sendNotification: mocks.send, setVapidDetails: vi.fn() } }));
vi.mock("@/shared/infra/http/middlewares/authenticate", () => ({
  authenticate: async (req: { user: unknown }) => { req.user = mocks.user; },
}));
vi.mock("@/shared/infra/http/middlewares/checkSubscription", () => ({ checkSubscription: async () => {} }));
vi.mock("@/shared/infra/http/middlewares/setRlsContext", () => ({ setRlsContext: async () => {} }));
vi.mock("@/modules/appointments/useCases/appointmentUseCases", () => ({ SendAppointmentRemindersUseCase: class {} }));
vi.mock("@/shared/infra/queue", () => ({}));
vi.mock("./notificationDeliveryService", () => ({ retryNotification: vi.fn() }));

const app = Fastify();
const endpoint = "https://fcm.googleapis.com/fcm/send/abc";
const subscription = {
  id: "device", userId: "owner", endpoint, p256dh: "a".repeat(87), auth: "b".repeat(22), updatedAt: new Date(),
};
const testPush = () => app.inject({ method: "POST", url: "/notifications/push/test", payload: { endpoint } });

beforeAll(async () => {
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ZodError) return reply.code(400).send({ invalid: true });
    return reply.send(err);
  });
  await app.register(notificationsRoutes);
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await app.close();
});
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("VAPID_SUBJECT", "mailto:test@example.com");
  vi.stubEnv("VAPID_PUBLIC_KEY", "public");
  vi.stubEnv("VAPID_PRIVATE_KEY", "private");
  mocks.user.role = "OWNER";
  mocks.accounts.mockResolvedValue([{ id: "owner", role: "OWNER", barbershopId: "shop" }]);
  mocks.subscriptions.findMany.mockResolvedValue([subscription]);
  mocks.subscriptions.updateMany.mockResolvedValue({ count: 1 });
  mocks.subscriptions.deleteMany.mockResolvedValue({ count: 1 });
  mocks.subscriptions.upsert.mockResolvedValue({ id: subscription.id });
  mocks.send.mockResolvedValue({});
});

describe("Web Push", () => {
  it("sends a test only to the current owner's device with credentials scoped to this call", async () => {
    const result = await testPush();
    expect(result.json()).toEqual({ success: true, data: { sent: 1, skipped: false } });
    expect(mocks.subscriptions.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        userId: "owner", barbershopId: "shop", endpoint,

      },
    }));
    expect(mocks.accounts).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: { in: ["owner"] }, active: true, deletedAt: null }),
    }));
    expect(mocks.send).toHaveBeenCalledWith(
      { endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
      expect.stringContaining("/app/settings?section=notifications"),
      expect.objectContaining({ vapidDetails: expect.objectContaining({ publicKey: "public" }) }),
    );
  });

  it("never broadcasts a legacy empty test to multiple devices", async () => {
    mocks.subscriptions.findMany.mockResolvedValue([subscription, { ...subscription, id: "other" }]);
    const result = await app.inject({ method: "POST", url: "/notifications/push/test", payload: {} });
    expect(result.statusCode).toBe(400);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("checks the current account and shop before reporting a browser subscription as enabled", async () => {
    const request = () => app.inject({
      method: "POST", url: "/notifications/push/subscriptions/status", payload: { endpoint },
    });
    expect((await request()).json()).toEqual({ success: true, data: { enabled: true } });
    mocks.subscriptions.findMany.mockResolvedValue([]);
    expect((await request()).json().data.enabled).toBe(false);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("requires effective owner access for the selected unit, including after revocation", async () => {
    mocks.accounts.mockResolvedValue([{ id: "owner", role: "EMPLOYEE", barbershopId: "home-shop" }]);
    mocks.access.mockResolvedValueOnce("FULL").mockResolvedValueOnce("OPERATIONAL");
    expect((await testPush()).json().data.sent).toBe(1);
    expect((await testPush()).json().data.sent).toBe(0);
    expect(mocks.access).toHaveBeenCalledWith("owner", "EMPLOYEE", "shop");
    expect(mocks.send).toHaveBeenCalledTimes(1);
  });

  it("never sends to deleted or inactive accounts", async () => {
    mocks.accounts.mockResolvedValue([]);
    expect((await testPush()).json().data.sent).toBe(0);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("rejects a test from an employee", async () => {
    mocks.user.role = "EMPLOYEE";
    expect((await testPush()).statusCode).toBe(403);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("does not offer a key when VAPID is incomplete", async () => {
    vi.stubEnv("VAPID_PRIVATE_KEY", "");
    const response = await app.inject({ url: "/notifications/push/public-key" });
    expect(response.json().data.publicKey).toBeNull();
    expect((await testPush()).json().data).toEqual({ sent: 0, skipped: true });
    expect(mocks.subscriptions.findMany).not.toHaveBeenCalled();
  });

  it("only expires the matching subscription on a permanent provider failure", async () => {
    mocks.subscriptions.findMany.mockResolvedValue([
      subscription, { ...subscription, id: "temporary" }, { ...subscription, id: "ok" },
    ]);
    mocks.send.mockRejectedValueOnce({ statusCode: 410 }).mockRejectedValueOnce({ statusCode: 503 });
    const result = await sendPushToBarbershop("shop", { title: "Agenda", body: "Teste" });
    expect(result).toEqual({ sent: 1, failed: 2, removed: 1, skipped: false });
    expect(mocks.subscriptions.deleteMany).toHaveBeenCalledTimes(1);
    expect(mocks.subscriptions.deleteMany).toHaveBeenCalledWith({
      where: { OR: [{ id: "device", updatedAt: subscription.updatedAt }] },
    });
    expect(mocks.subscriptions.updateMany).toHaveBeenCalledTimes(1);
  });

  it("keeps a shared browser subscription linked to only the current account", async () => {
    const result = await app.inject({
      method: "POST", url: "/notifications/push/subscriptions",
      payload: { endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
    });
    expect(result.json().data).toEqual({ id: "device", enabled: true });
    expect(mocks.subscriptions.deleteMany).toHaveBeenCalledWith({
      where: { endpoint, userId: { not: "owner" }, p256dh: subscription.p256dh, auth: subscription.auth },
    });
    const removed = await app.inject({
      method: "DELETE", url: "/notifications/push/subscriptions", payload: { endpoint },
    });
    expect(removed.json().data.enabled).toBe(false);
    expect(mocks.subscriptions.deleteMany).toHaveBeenLastCalledWith({ where: { endpoint, userId: "owner" } });
  });

  it("does not send to arbitrary URLs, including subscriptions saved before validation", async () => {
    const invalid = "https://example.com/push";
    const result = await app.inject({
      method: "POST", url: "/notifications/push/subscriptions",
      payload: { endpoint: invalid, keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
    });
    expect(result.statusCode).toBe(400);
    mocks.subscriptions.findMany.mockResolvedValue([{ ...subscription, endpoint: invalid }]);
    expect((await sendPushToBarbershop("shop", { title: "Agenda", body: "Teste" })).sent).toBe(0);
    expect(mocks.send).not.toHaveBeenCalled();
  });
});

describe("notification management", () => {
  it("uses the authenticated shop for history and preserves pagination and masked details", async () => {
    mocks.deliveries.count.mockResolvedValue(7);
    mocks.deliveries.findMany.mockResolvedValue([{ barbershop: { name: "A" }, errorCode: "E" }]);
    const result = await app.inject({
      url: "/notifications/deliveries?barbershopId=12345678-1234-4234-8234-123456789012&page=2&limit=3",
    });
    expect(mocks.deliveries.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { barbershopId: "shop" }, skip: 3, take: 3,
    }));
    expect(result.json().meta).toEqual({ page: 2, limit: 3, total: 7, totalPages: 3 });
    expect(result.json().data[0]).toMatchObject({ barbershopName: "A", lastErrorCode: "E" });
  });

  it("returns the same merged defaults after updating preferences as on read", async () => {
    const changed = { channel: "WHATSAPP", type: "APPOINTMENT_CANCELED_OWNER", enabled: false };
    mocks.preferences.findMany.mockResolvedValue([changed]);
    const url = "/notifications/preferences";
    const written = await app.inject({ method: "PATCH", url, payload: { preferences: [changed] } });
    const read = await app.inject({ url });
    expect(read.json().data.preferences).toContainEqual(expect.objectContaining(changed));
    expect(written.json()).toEqual(read.json());
    expect(mocks.preferences.upsert).toHaveBeenCalledTimes(1);
  });
});
