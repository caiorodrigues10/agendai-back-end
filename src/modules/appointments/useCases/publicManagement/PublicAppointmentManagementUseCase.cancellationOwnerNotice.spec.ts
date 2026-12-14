/// <reference types="vitest/globals" />

const mocks = vi.hoisted(() => ({
  appointmentFindFirst: vi.fn(),
  appointmentUpdate: vi.fn(),
  appointmentPolicyUpsert: vi.fn(),
  transaction: vi.fn(),
  acquireDayLock: vi.fn(),
  refundPromotionUsages: vi.fn(),
  publishRealtime: vi.fn(),
  sendPushToBarbershop: vi.fn(),
  enqueueEmail: vi.fn(),
  getOwnerContactForBarbershop: vi.fn(),
  purgeAppointmentReferenceImages: vi.fn(),
  notifyOwnerCancellation: vi.fn(),
  callOrder: [] as string[],
}));

vi.mock("@/libs/prismaClient", () => ({
  prisma: {
    appointment: { findFirst: mocks.appointmentFindFirst },
    appointmentPolicy: { upsert: mocks.appointmentPolicyUpsert },
    $transaction: mocks.transaction,
  },
}));

vi.mock("../../services/publicAppointmentToken", () => ({
  readPublicAppointmentToken: vi.fn(() => ({
    sub: "20000000-0000-4000-8000-000000000002",
    barbershopId: "10000000-0000-4000-8000-000000000001",
    version: 1,
  })),
  createPublicAppointmentToken: vi.fn(() => "session-token"),
}));

vi.mock("@/modules/pricingEngine/appointmentPricing", () => ({
  refundPromotionUsages: mocks.refundPromotionUsages,
}));

vi.mock("@/shared/services/realtimeService", () => ({
  publishRealtime: mocks.publishRealtime,
}));

vi.mock("@/modules/notifications/services/pushNotificationService", () => ({
  sendPushToBarbershop: mocks.sendPushToBarbershop,
}));

vi.mock("../../utils/assertAppointmentBookable", () => ({
  assertAppointmentBookable: vi.fn().mockResolvedValue({ durationMinutes: 30 }),
}));

vi.mock("@/shared/infra/queue/emailQueue", () => ({
  enqueueEmail: mocks.enqueueEmail,
}));

vi.mock("@/modules/email/services/ownerContact", () => ({
  getOwnerContactForBarbershop: mocks.getOwnerContactForBarbershop,
}));

vi.mock("@/modules/appointments/referenceImages/services/purgeAppointmentReferenceImages", () => ({
  purgeAppointmentReferenceImages: mocks.purgeAppointmentReferenceImages,
}));

vi.mock("@/modules/appointments/services/notifyOwnerCancellation", () => ({
  notifyOwnerCancellation: mocks.notifyOwnerCancellation,
}));

vi.mock("@/shared/utils/logger", () => ({
  getModuleLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

import { PublicAppointmentManagementUseCase } from "./PublicAppointmentManagementUseCase";

const SHOP_ID = "10000000-0000-4000-8000-000000000001";
const APPOINTMENT_ID = "20000000-0000-4000-8000-000000000002";

/**
 * Agendamento `offsetHours` horas à frente, escrito no MESMO formato usado
 * pelo produto (data civil + hora do salão em -03:00).
 */
function appointmentAt(offsetHours: number) {
  const target = new Date(Date.now() + offsetHours * 3_600_000);
  const local = new Date(target.getTime() - 3 * 3_600_000).toISOString();
  const date = local.slice(0, 10);
  const time = local.slice(11, 16);
  return {
    id: APPOINTMENT_ID,
    barbershopId: SHOP_ID,
    serviceId: "service-1",
    staffId: "staff-1",
    customerName: "Marina Souza",
    whatsapp: "11999999999",
    date: new Date(`${date}T00:00:00.000Z`),
    time,
    status: "CONFIRMED",
    publicAccessVersion: 1,
    source: "PUBLIC_LINK",
    clientId: null,
    service: { name: "Corte", price: 60, avgTimeMinutes: 30 },
    staff: { name: "Beto" },
    barbershop: { name: "Studio Bela", address: "Rua A", city: "São Paulo" },
    client: null,
  };
}

/** Fixture do agendamento usado pelos mocks (definida por teste). */
let appointmentFixture: ReturnType<typeof appointmentAt>;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.callOrder.length = 0;
  appointmentFixture = appointmentAt(48);
  mocks.appointmentFindFirst.mockImplementation(async () => appointmentFixture);
  mocks.appointmentPolicyUpsert.mockResolvedValue({
    allowPublicCancellation: true,
    cancelNoticeMinutes: 0,
  });
  mocks.appointmentUpdate.mockImplementation(async () => {
    mocks.callOrder.push("appointment.update");
    return { ...appointmentFixture, status: "CANCELLED" };
  });
  const transaction = {
    $executeRaw: mocks.acquireDayLock,
    appointment: { update: mocks.appointmentUpdate },
  };
  mocks.transaction.mockImplementation(async (fn: (tx: typeof transaction) => Promise<unknown>) =>
    fn(transaction),
  );
  mocks.refundPromotionUsages.mockResolvedValue(undefined);
  mocks.publishRealtime.mockReturnValue(undefined);
  mocks.sendPushToBarbershop.mockResolvedValue({ sent: 1, skipped: false });
  mocks.enqueueEmail.mockResolvedValue(undefined);
  mocks.getOwnerContactForBarbershop.mockResolvedValue({
    name: "Dono",
    email: "dono@exemplo.test",
  });
  mocks.purgeAppointmentReferenceImages.mockResolvedValue(undefined);
  mocks.notifyOwnerCancellation.mockResolvedValue(undefined);
});

describe("Avisos de mudanças pelo link público", () => {
  it("envia o dia cancelado sem expor o cliente ou o motivo", async () => {
    const date = appointmentFixture.date.toISOString().slice(0, 10);
    await new PublicAppointmentManagementUseCase().cancel("session-token", "Vou viajar");

    expect(mocks.publishRealtime).toHaveBeenCalledExactlyOnceWith(SHOP_ID, "appointments:changed");
    expect(mocks.sendPushToBarbershop).toHaveBeenCalledExactlyOnceWith(SHOP_ID, expect.objectContaining({
      title: "Agendamento cancelado",
      date,
      url: `/app/appointments?date=${date}`,
    }));
    const payload = JSON.stringify(mocks.sendPushToBarbershop.mock.calls[0][1]);
    expect(payload).not.toContain(appointmentFixture.customerName);
    expect(payload).not.toContain(appointmentFixture.whatsapp);
    expect(payload).not.toContain("Vou viajar");
  });

  it("publica a nova data sem aguardar a entrega do push", async () => {
    const updated = appointmentAt(96);
    const date = updated.date.toISOString().slice(0, 10);
    mocks.appointmentPolicyUpsert.mockResolvedValueOnce({
      allowPublicReschedule: true,
      rescheduleNoticeMinutes: 0,
    });
    mocks.appointmentUpdate.mockResolvedValueOnce(updated);
    mocks.sendPushToBarbershop.mockImplementationOnce(() => new Promise(() => {}));

    const result = await new PublicAppointmentManagementUseCase().reschedule("session-token", date, updated.time);
    expect(result.appointment.date).toEqual(updated.date);
    expect(mocks.acquireDayLock).toHaveBeenCalledBefore(mocks.appointmentUpdate);
    expect(mocks.publishRealtime).toHaveBeenCalledExactlyOnceWith(SHOP_ID, "appointments:changed");
    expect(mocks.sendPushToBarbershop).toHaveBeenCalledExactlyOnceWith(SHOP_ID, expect.objectContaining({
      title: "Agendamento remarcado",
      date,
      url: `/app/appointments?date=${date}`,
    }));
  });
});

describe("PublicAppointmentManagementUseCase.cancel — aviso ao dono", () => {
  it("avisa o dono depois de gravar o cancelamento", async () => {
    const appointment = appointmentAt(48);
    appointmentFixture = appointment;
    mocks.notifyOwnerCancellation.mockImplementation(async () => {
      mocks.callOrder.push("notifyOwnerCancellation");
    });

    const result = await new PublicAppointmentManagementUseCase().cancel(
      "session-token",
      "Vou viajar",
    );

    expect(mocks.callOrder).toEqual(["appointment.update", "notifyOwnerCancellation"]);
    expect(mocks.notifyOwnerCancellation).toHaveBeenCalledTimes(1);
    expect(mocks.notifyOwnerCancellation).toHaveBeenCalledWith({
      appointmentId: APPOINTMENT_ID,
      barbershopId: SHOP_ID,
      clientName: "Marina Souza",
      serviceName: "Corte",
      shopName: "Studio Bela",
      appointmentDate: appointment.date,
      appointmentTime: appointment.time,
      // Status ANTES do cancelamento.
      appointmentStatus: "CONFIRMED",
      reason: "Vou viajar",
    });
    expect(result.status).toBe("CANCELLED");
  });

  it("avisa também quando o cancelamento NÃO é urgente (mais de 24h)", async () => {
    appointmentFixture = appointmentAt(72);

    await new PublicAppointmentManagementUseCase().cancel("session-token");

    expect(mocks.notifyOwnerCancellation).toHaveBeenCalledTimes(1);
    // O e-mail urgente continua sendo só para a janela de 24h.
    expect(mocks.enqueueEmail).not.toHaveBeenCalled();
  });

  it("mantém o e-mail urgente existente e não o duplica", async () => {
    appointmentFixture = appointmentAt(2);

    await new PublicAppointmentManagementUseCase().cancel("session-token");

    expect(mocks.enqueueEmail).toHaveBeenCalledTimes(1);
    expect(mocks.enqueueEmail.mock.calls[0][0]).toMatchObject({
      kind: "appointment_urgent_cancelled",
      cancelledBy: "CLIENTE",
      deduplicationKey: `appt-cancelled:${APPOINTMENT_ID}`,
    });
    // O WhatsApp do dono é o novo canal; o e-mail urgente não é duplicado.
    expect(mocks.notifyOwnerCancellation).toHaveBeenCalledTimes(1);
  });

  it("não espera o aviso para responder ao cliente", async () => {
    appointmentFixture = appointmentAt(48);
    mocks.notifyOwnerCancellation.mockImplementation(() => new Promise<void>(() => {}));

    const result = await new PublicAppointmentManagementUseCase().cancel("session-token");

    expect(result.status).toBe("CANCELLED");
    expect(mocks.notifyOwnerCancellation).toHaveBeenCalledTimes(1);
  });

  it("falha no aviso não derruba o cancelamento", async () => {
    appointmentFixture = appointmentAt(48);
    mocks.notifyOwnerCancellation.mockRejectedValue(new Error("fila fora do ar"));

    const result = await new PublicAppointmentManagementUseCase().cancel("session-token");

    expect(result.status).toBe("CANCELLED");
    expect(mocks.appointmentUpdate).toHaveBeenCalledTimes(1);
  });
});
