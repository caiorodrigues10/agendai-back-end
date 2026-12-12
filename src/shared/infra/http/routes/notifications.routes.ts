import { FastifyInstance, type FastifyRequest } from "fastify";
import { z } from "zod";
import { container } from "tsyringe";
import { authenticate } from "../middlewares/authenticate";
import { authorize } from "../middlewares/authorize";
import { checkSubscription } from "../middlewares/checkSubscription";
import { setRlsContext } from "../middlewares/setRlsContext";
import { enqueueWhatsApp } from "@/shared/infra/queue";
import { SendAppointmentRemindersUseCase } from "@/modules/appointments/useCases/appointmentUseCases";
import { IBarbershopRepository } from "@/modules/barbershops/repositories/IBarbershopRepository";
import { AppError } from "@/shared/errors/AppError";
import { requireOpenShopWhatsAppInstance } from "@/modules/barbershops/utils/requireOpenShopWhatsApp";
import { listDeliveries } from "@/modules/notifications/repositories/notificationHistory";
import { readPreferences, updatePreferences } from "@/modules/notifications/services/notificationPreferences";
import { retryNotification } from "@/modules/notifications/services/notificationDeliveryService";
import {
  getPushPublicKey,
  isDeviceEnabled,
  subscribeDevice,
  testDevicePush,
  unsubscribeDevice,
} from "@/modules/notifications/services/pushNotificationService";

const whatsappBodySchema = z.object({
  phone: z.string().min(8).max(20),
  message: z.string().min(1).max(2000),
  barbershopId: z.string().uuid(),
});

const pushSubscriptionSchema = z.object({
  endpoint: z.string().url().max(2000),
  keys: z.object({ p256dh: z.string().min(16).max(500), auth: z.string().min(8).max(500) }),
  userAgent: z.string().max(500).optional(),
});

const listSchema = z.object({
  channel: z.enum(["EMAIL", "WHATSAPP"]).optional(),
  status: z.enum([
    "PENDING", "QUEUED", "PROCESSING", "RETRYING", "SENT", "DELIVERED", "READ",
    "FAILED", "BOUNCED", "COMPLAINED", "SUPPRESSED", "SKIPPED", "CANCELED",
  ]).optional(),
  type: z.string().trim().max(80).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  barbershopId: z.string().uuid().optional(),
});

const preferencesSchema = z.object({
  preferences: z.array(z.object({
    channel: z.literal("WHATSAPP"),
    type: z.string().trim().max(80),
    enabled: z.boolean(),
  })).max(50),
});

function ownerShop(user: NonNullable<FastifyRequest["user"]>): string {
  if (!user.barbershopId) throw new AppError("Usuário sem salão vinculado", 403);
  return user.barbershopId;
}

export async function notificationsRoutes(app: FastifyInstance) {
  const staffGuard = [
    authenticate,
    authorize(["MASTER_ADMIN", "OWNER", "EMPLOYEE"]),
    checkSubscription,
    setRlsContext,
  ];

  const ownerGuard = [authenticate, authorize(["OWNER"]), checkSubscription, setRlsContext];
  const deviceSchema = pushSubscriptionSchema.pick({ endpoint: true });

  app.get("/notifications/push/public-key", { preHandler: ownerGuard }, async (_request, reply) => {
    return reply.send({ success: true, data: { publicKey: getPushPublicKey() } });
  });

  app.post("/notifications/push/subscriptions", { preHandler: ownerGuard }, async (request, reply) => {
    const subscription = pushSubscriptionSchema.parse(request.body);
    const user = request.user!;
    const saved = await subscribeDevice(user.id, ownerShop(user), subscription);
    return reply.send({ success: true, data: { id: saved.id, enabled: true } });
  });

  app.delete("/notifications/push/subscriptions", { preHandler: staffGuard }, async (request, reply) => {
    const { endpoint } = deviceSchema.parse(request.body);
    await unsubscribeDevice(request.user!.id, endpoint);
    return reply.send({ success: true, data: { enabled: false } });
  });

  app.post("/notifications/push/subscriptions/status", { preHandler: ownerGuard }, async (request, reply) => {
    const user = request.user!;
    const { endpoint } = deviceSchema.parse(request.body);
    const enabled = await isDeviceEnabled(ownerShop(user), user.id, endpoint);
    return reply.send({ success: true, data: { enabled } });
  });

  app.post("/notifications/push/test", { preHandler: ownerGuard }, async (request, reply) => {
    const user = request.user!;
    const { endpoint } = deviceSchema.partial().parse(request.body ?? {});
    const result = await testDevicePush(ownerShop(user), user.id, endpoint);
    return reply.send({ success: true, data: result });
  });

  /** POST /notifications/whatsapp — envio manual pelo staff (ex.: aviso ao cliente). */
  app.post("/notifications/whatsapp", { preHandler: staffGuard }, async (request, reply) => {
    const { phone, message, barbershopId } = whatsappBodySchema.parse(request.body);
    const user = request.user!;

    if (user.role !== "MASTER_ADMIN" && user.barbershopId !== barbershopId) {
      throw new AppError("Acesso negado: você não pertence a este salão", 403);
    }

    const shop = await container
      .resolve<IBarbershopRepository>("BarbershopRepository")
      .findById(barbershopId);
    const instanceName = await requireOpenShopWhatsAppInstance(shop);

    const idempotencyHeader = request.headers["idempotency-key"];
    const idempotencyKey = Array.isArray(idempotencyHeader) ? idempotencyHeader[0] : idempotencyHeader;
    if (!idempotencyKey || idempotencyKey.length < 8 || idempotencyKey.length > 180) {
      throw new AppError("Idempotency-Key obrigatório e inválido", 400);
    }

    const queued = await enqueueWhatsApp({
      phone,
      message,
      instanceName,
      deduplicationKey: `manual:${barbershopId}:${idempotencyKey}`,
      notificationType: "MANUAL",
      barbershopId,
      sourceType: "MANUAL_NOTIFICATION",
      sourceId: idempotencyKey,
    });
    return reply.status(202).send({
      success: true,
      data: {
        deliveryId: queued?.deliveryId ?? null,
        status: queued?.status ?? "QUEUED",
        queued: true,
      },
    });
  });

  const historyGuard = [
    authenticate,
    authorize(["MASTER_ADMIN", "OWNER"]),
    checkSubscription,
    setRlsContext,
  ];

  app.get("/notifications/deliveries", { preHandler: historyGuard }, async (request, reply) => {
    const query = listSchema.parse(request.query);
    const user = request.user!;
    const barbershopId = user.role === "MASTER_ADMIN"
      ? query.barbershopId
      : ownerShop(user);
    const history = await listDeliveries({ ...query, barbershopId });
    return reply.send({ success: true, ...history });
  });

  app.post(
    "/notifications/deliveries/:id/retry",
    { preHandler: historyGuard },
    async (request, reply) => {
      const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
      const rawKey = request.headers["idempotency-key"];
      const key = Array.isArray(rawKey) ? rawKey[0] : rawKey;
      if (!key || key.length < 8 || key.length > 180) {
        throw new AppError("Idempotency-Key obrigatório e inválido", 400);
      }
      const delivery = await retryNotification(
        id,
        key,
        request.user!.role === "MASTER_ADMIN" ? undefined : ownerShop(request.user!),
      );
      return reply.status(202).send({
        success: true,
        data: { deliveryId: delivery.id, status: delivery.status, queued: true },
      });
    },
  );

  app.get("/notifications/preferences", { preHandler: ownerGuard }, async (request, reply) => {
    const preferences = await readPreferences(ownerShop(request.user!));
    return reply.send({ success: true, data: { preferences } });
  });

  app.patch("/notifications/preferences", { preHandler: ownerGuard }, async (request, reply) => {
    const input = preferencesSchema.parse(request.body);
    const preferences = await updatePreferences(ownerShop(request.user!), input.preferences);
    return reply.send({ success: true, data: { preferences } });
  });

  /**
   * POST /notifications/appointment-reminders/run
   * Disparo manual do job de lembretes (debug/produção sem esperar o cron).
   * Apenas MASTER_ADMIN.
   */
  app.post(
    "/notifications/appointment-reminders/run",
    { preHandler: [authenticate, authorize(["MASTER_ADMIN"]), setRlsContext] },
    async (_request, reply) => {
      const useCase = container.resolve(SendAppointmentRemindersUseCase);
      const result = await useCase.execute();
      return reply.send({ success: true, data: result });
    }
  );
}
