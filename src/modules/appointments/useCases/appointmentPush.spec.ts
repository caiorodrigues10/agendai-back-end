/// <reference types="vitest/globals" />
import type { IAppointmentRepository } from "../repositories/IAppointmentRepository";
import { prisma } from "@/libs/prismaClient";
import {
  type AppointmentAtomicDeps,
  CancelAppointmentUseCase,
  CreateAppointmentUseCase,
  CreatePublicAppointmentUseCase,
  UpdateAppointmentUseCase,
} from "./appointmentUseCases";

const events = vi.hoisted(() => ({ realtime: vi.fn(), push: vi.fn() }));
vi.mock("@/libs/prismaClient", () => ({
  prisma: {
    appointment: {
      create: async () => record,
      findUniqueOrThrow: async () => record,
      update: async ({ data }: { data: Partial<typeof record> }) => ({ ...record, ...data }),
    },
  },
}));
vi.mock("@/shared/services/realtimeService", () => ({ publishRealtime: events.realtime }));
vi.mock("@/modules/notifications/services/pushNotificationService", () => ({
  sendPushToBarbershop: events.push,
}));
vi.mock("@/shared/utils/assertOperationEnabled", () => ({ assertOperationEnabled: vi.fn() }));
vi.mock("@/modules/clients/utils/ensureSalonClient", () => ({
  upsertSalonClientRecord: async () => ({ id: "client" }),
}));
vi.mock("@/modules/pricingEngine/appointmentPricing", () => ({
  priceAppointment: async () => ({
    primaryServiceId: "service",
    result: { lines: [], appliedPromotions: [], listTotal: 50, discountTotal: 0, total: 50 },
  }),
  buildAppointmentItems: () => [],
  buildPricingSnapshot: () => ({}),
  consumePromotionUsages: vi.fn(),
}));
vi.mock("../referenceImages/services/purgeAppointmentReferenceImages", () => ({
  purgeAppointmentReferenceImages: vi.fn(),
}));

const input = {
  barbershopId: "shop",
  serviceId: "service",
  staffId: "staff",
  customerName: "Marina Souza",
  whatsapp: "11999999999",
  date: "2027-03-05",
  time: "11:00",
};
const owner = { role: "OWNER", barbershopId: input.barbershopId };
const record = { ...input, id: "appointment", date: new Date(input.date), status: "CONFIRMED" };
const repo = { findById: async () => record } as unknown as IAppointmentRepository;

// Exercita o caminho transacional, sem o atalho UNIT_TEST_ATOMIC_DEPS.
function atomicDeps(rollback = false): AppointmentAtomicDeps {
  return {
    bookable: async () => ({ durationMinutes: 30 }),
    lock: { acquire: async () => async () => {} },
    tx: async (execute) => {
      const result = await execute(prisma);
      expect(events.realtime).not.toHaveBeenCalled();
      expect(events.push).not.toHaveBeenCalled();
      if (rollback) throw new Error("rollback");
      return result;
    },
  };
}

function expectPublication(title: string, date: string) {
  expect(events.realtime).toHaveBeenCalledExactlyOnceWith(input.barbershopId, "appointments:changed");
  expect(events.push).toHaveBeenCalledExactlyOnceWith(input.barbershopId, expect.objectContaining({
    title,
    date,
    url: `/app/appointments?date=${date}`,
  }));
  const payload = JSON.stringify(events.push.mock.calls[0][1]);
  expect(payload).not.toContain(input.customerName);
  expect(payload).not.toContain(input.whatsapp);
}

describe("Avisos de agenda após a persistência", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    events.push.mockResolvedValue({ sent: 1, skipped: false });
  });

  it.each(["painel", "página pública"])("publica uma criação por %s", async (channel) => {
    if (channel === "painel") {
      await new CreateAppointmentUseCase(repo).execute(input, owner, atomicDeps());
    } else {
      await new CreatePublicAppointmentUseCase(repo).execute(input, atomicDeps());
    }
    expectPublication("Novo agendamento", input.date);
  });

  it("não anuncia uma criação revertida", async () => {
    await expect(new CreateAppointmentUseCase(repo).execute(input, owner, atomicDeps(true)))
      .rejects.toThrow("rollback");
    expect(events.push).not.toHaveBeenCalled();
    expect(events.realtime).not.toHaveBeenCalled();
  });

  it("libera o lock e não publica se a transação de remarcação falhar", async () => {
    const deps = atomicDeps(true);
    const release = vi.fn().mockResolvedValue(undefined);
    deps.lock.acquire = async () => release;
    await expect(new UpdateAppointmentUseCase(repo).execute(record.id, { time: "14:30" }, owner, deps))
      .rejects.toThrow("rollback");
    expect(release).toHaveBeenCalledOnce();
    expect(events.push).not.toHaveBeenCalled();
    expect(events.realtime).not.toHaveBeenCalled();
  });

  it("não avisa o salão se o cancelamento não foi gravado", async () => {
    const cancel = vi.fn().mockRejectedValue(new Error("rollback"));
    await expect(new CancelAppointmentUseCase(repo, undefined, { cancel }).execute(record.id, owner))
      .rejects.toThrow("rollback");
    expect(events.push).not.toHaveBeenCalled();
    expect(events.realtime).not.toHaveBeenCalled();
  });

  it("usa a nova data na remarcação interna", async () => {
    const date = "2027-03-06";
    await new UpdateAppointmentUseCase(repo).execute(record.id, { date }, owner, atomicDeps());
    expectPublication("Agendamento remarcado", date);
  });

  it("envia o aviso pelo fluxo dedicado de cancelamento e tolera falha no push", async () => {
    const cancel = vi.fn().mockResolvedValue(undefined);
    events.push.mockRejectedValueOnce(new Error("push indisponível"));
    await new CancelAppointmentUseCase(repo, undefined, { cancel }).execute(
      record.id, owner, undefined, { notifyClient: false },
    );
    expect(cancel).toHaveBeenCalledOnce();
    expectPublication("Agendamento cancelado", input.date);
    expect(cancel).toHaveBeenCalledBefore(events.push);
  });

  it("recusa cancelamento pela edição e não publica eventos", async () => {
    await expect(new UpdateAppointmentUseCase(repo).execute(record.id, { status: "CANCELLED" }, owner))
      .rejects.toThrow(/fluxo específico/);
    expect(events.push).not.toHaveBeenCalled();
    expect(events.realtime).not.toHaveBeenCalled();
  });
});
