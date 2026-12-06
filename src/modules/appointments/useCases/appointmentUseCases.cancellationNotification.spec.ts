/// <reference types="vitest/globals" />

const mocks = vi.hoisted(() => ({
  notifyClientCancellation: vi.fn(),
  buildPublicBookingUrl: vi.fn(),
}));

vi.mock("@/modules/appointments/services/notifyClientCancellation", () => ({
  notifyClientCancellation: mocks.notifyClientCancellation,
  buildPublicBookingUrl: mocks.buildPublicBookingUrl,
}));

vi.mock("@/shared/services/realtimeService", () => ({
  publishRealtime: vi.fn(),
}));

import type { FastifyReply, FastifyRequest } from "fastify";
import { container } from "tsyringe";
import { AppointmentController } from "@/modules/appointments/controllers/AppointmentController";
import { createOwnerBotActions } from "@/modules/whatsappOwnerBot/ownerBotActions";
import type { IAppointmentResponseDTO } from "@/modules/appointments/dtos/IAppointmentDTO";
import { CancelAppointmentUseCase } from "./appointmentUseCases";

const APPOINTMENT_ID = "20000000-0000-4000-8000-000000000002";
const SHOP_ID = "10000000-0000-4000-8000-000000000001";
const PUBLIC_URL = `https://app.agendaja.com.br/queue/${SHOP_ID}?tab=appointments`;

const appointment = {
  id: APPOINTMENT_ID,
  barbershopId: SHOP_ID,
  barbershopName: "Studio Bela",
  serviceId: "30000000-0000-4000-8000-000000000003",
  serviceName: "Corte",
  customerName: "Marina Souza",
  whatsapp: "(11) 98888-7777",
  date: new Date("2027-01-20T00:00:00.000Z"),
  time: "14:30",
  status: "CONFIRMED",
  clientId: null,
  clientPackageId: null,
} as unknown as IAppointmentResponseDTO;

function fakeReply(): FastifyReply {
  return {
    status: vi.fn().mockReturnThis(),
    send: vi.fn().mockReturnThis(),
  } as unknown as FastifyReply;
}

function registerDependencies(order: string[]) {
  const repo = {
    findById: vi.fn(async () => appointment),
    delete: vi.fn(async () => undefined),
  };
  const packages = {
    restoreSessions: vi.fn(async () => undefined),
  };
  const cancellation = {
    cancel: vi.fn(async () => {
      order.push("persist");
    }),
  };

  container.registerInstance("AppointmentRepository", repo);
  container.registerInstance("ClientPackageRepository", packages);
  container.registerInstance("AppointmentCancellationRepository", cancellation);

  return { repo, packages, cancellation };
}

beforeEach(() => {
  vi.clearAllMocks();
  container.clearInstances();
  mocks.buildPublicBookingUrl.mockReturnValue(PUBLIC_URL);
  mocks.notifyClientCancellation.mockResolvedValue(undefined);
});

describe("cancelamento — um único ponto de aviso ao cliente", () => {
  it("painel DELETE chama o aviso uma vez, depois de gravar o cancelamento", async () => {
    const order: string[] = [];
    registerDependencies(order);
    mocks.notifyClientCancellation.mockImplementation(async () => {
      order.push("notify");
    });
    const controller = new AppointmentController();

    await controller.cancel(
      {
        params: { id: APPOINTMENT_ID },
        user: { role: "OWNER", barbershopId: SHOP_ID },
      } as unknown as FastifyRequest,
      fakeReply(),
    );

    expect(order).toEqual(["persist", "notify"]);
    expect(mocks.notifyClientCancellation).toHaveBeenCalledTimes(1);
    expect(mocks.notifyClientCancellation).toHaveBeenCalledWith(
      expect.objectContaining({
        appointmentId: APPOINTMENT_ID,
        barbershopId: SHOP_ID,
        clientName: "Marina Souza",
        clientPhone: "(11) 98888-7777",
        shopName: "Studio Bela",
        serviceName: "Corte",
        appointmentDate: appointment.date,
        appointmentTime: "14:30",
        appointmentStatus: "CONFIRMED",
        publicBookingUrl: PUBLIC_URL,
      }),
    );
  });

  it("painel POST com motivo chama o aviso uma vez", async () => {
    const order: string[] = [];
    registerDependencies(order);
    mocks.notifyClientCancellation.mockImplementation(async () => {
      order.push("notify");
    });
    const controller = new AppointmentController();

    await controller.cancelWithReason(
      {
        params: { id: APPOINTMENT_ID },
        body: { reason: "Manutenção da própria agenda" },
        user: { role: "OWNER", barbershopId: SHOP_ID },
      } as unknown as FastifyRequest,
      fakeReply(),
    );

    expect(order).toEqual(["persist", "notify"]);
    expect(mocks.notifyClientCancellation).toHaveBeenCalledTimes(1);
    expect(mocks.notifyClientCancellation).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "Manutenção da própria agenda" }),
    );
  });

  it("robô chama o mesmo use case e o aviso uma vez", async () => {
    const order: string[] = [];
    registerDependencies(order);
    mocks.notifyClientCancellation.mockImplementation(async () => {
      order.push("notify");
    });
    const actions = createOwnerBotActions();

    await actions.cancelAppointment(
      APPOINTMENT_ID,
      { userId: "owner-1", role: "OWNER", barbershopId: SHOP_ID },
      "Manutenção da própria agenda",
    );

    expect(order).toEqual(["persist", "notify"]);
    expect(mocks.notifyClientCancellation).toHaveBeenCalledTimes(1);
    expect(mocks.notifyClientCancellation).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "Manutenção da própria agenda" }),
    );
  });

  it("mantém o aviso no serviço central mesmo sem nome de cliente", async () => {
    registerDependencies([]);
    const withoutName = {
      ...appointment,
      customerName: "   ",
    } as unknown as IAppointmentResponseDTO;

    await new CancelAppointmentUseCase(
      { findById: vi.fn(async () => withoutName) } as never,
      undefined,
      { cancel: vi.fn(async () => undefined) } as never,
    ).execute(APPOINTMENT_ID, { role: "OWNER", barbershopId: SHOP_ID });

    expect(mocks.notifyClientCancellation).toHaveBeenCalledTimes(1);
    expect(mocks.notifyClientCancellation).toHaveBeenCalledWith(
      expect.objectContaining({ clientName: "   " }),
    );
  });

  it("cancelamento de sistema (notifyClient: false) não avisa o cliente", async () => {
    registerDependencies([]);
    const useCase = new CancelAppointmentUseCase(
      { findById: vi.fn(async () => appointment) } as never,
      undefined,
      { cancel: vi.fn(async () => undefined) } as never,
    );

    await useCase.execute(
      APPOINTMENT_ID,
      { role: "OWNER", barbershopId: SHOP_ID },
      undefined,
      { notifyClient: false },
    );

    expect(mocks.notifyClientCancellation).not.toHaveBeenCalled();
  });

  it("falha do aviso não desfaz nem derruba o cancelamento", async () => {
    registerDependencies([]);
    mocks.notifyClientCancellation.mockRejectedValue(new Error("fila indisponível"));

    const useCase = new CancelAppointmentUseCase(
      { findById: vi.fn(async () => appointment) } as never,
      undefined,
      { cancel: vi.fn(async () => undefined) } as never,
    );

    await expect(
      useCase.execute(APPOINTMENT_ID, { role: "OWNER", barbershopId: SHOP_ID }),
    ).resolves.toBeUndefined();
    expect(mocks.notifyClientCancellation).toHaveBeenCalledTimes(1);
  });
});
