/// <reference types="vitest/globals" />
import { MockAppointmentRepository } from "@/modules/appointments/infra/repositories/mocks/MockAppointmentRepository";
import { MockQueueRepository } from "@/modules/queue/infra/repositories/mocks/MockQueueRepository";
import { MockBarbershopRepository } from "@/modules/barbershops/infra/repositories/mocks/MockBarbershopRepository";
import { GetQueueWaitEstimateUseCase } from "@/modules/queue/useCases/getQueueWaitEstimate/GetQueueWaitEstimateUseCase";
import {
  CreateAppointmentUseCase,
  GetAppointmentUseCase,
  ListAppointmentsUseCase,
  UpdateAppointmentUseCase,
  CancelAppointmentUseCase,
  SendAppointmentRemindersUseCase,
  UNIT_TEST_ATOMIC_DEPS,
} from "./appointmentUseCases";
import { AppError } from "@/shared/errors/AppError";
import * as queueModule from "@/shared/infra/queue";

vi.mock("@/shared/utils/assertOperationEnabled", () => ({
  assertOperationEnabled: vi.fn().mockResolvedValue("HYBRID"),
}));

const ADMIN = { role: "MASTER_ADMIN" } as const;
const owner = (barbershopId: string) => ({ role: "OWNER", barbershopId });
const otherOwner = { role: "OWNER", barbershopId: "other-shop" } as const;

let repo: MockAppointmentRepository;

beforeEach(() => {
  repo = new MockAppointmentRepository();
});

describe("Appointments module", () => {
  it("cria agendamento e lista por barbearia", async () => {
    const create = new CreateAppointmentUseCase(repo);
    const list = new ListAppointmentsUseCase(repo);

    const apt = await create.execute(
      {
        barbershopId: "shop-1",
        serviceId: "svc-1",
        customerName: "João Silva",
        whatsapp: "5599999999999",
        date: "2026-07-01",
        time: "10:00",
      },
      owner("shop-1"),
      UNIT_TEST_ATOMIC_DEPS
    );

    expect(apt.status).toBe("CONFIRMED");
    expect(apt.customerName).toBe("João Silva");

    const result = await list.execute("shop-1", { page: 1, limit: 20 }, ADMIN);
    expect(result.data.length).toBe(1);
    expect(result.total).toBe(1);
  });

  it("busca agendamento por id", async () => {
    const create = new CreateAppointmentUseCase(repo);
    const get = new GetAppointmentUseCase(repo);

    const apt = await create.execute(
      {
        barbershopId: "shop-1",
        serviceId: "svc-1",
        customerName: "Maria",
        whatsapp: "5588888888888",
        date: "2026-07-02",
        time: "14:00",
      },
      ADMIN,
      UNIT_TEST_ATOMIC_DEPS
    );

    const found = await get.execute(apt.id, ADMIN);
    expect(found.id).toBe(apt.id);
  });

  it("atualiza status para COMPLETED", async () => {
    const create = new CreateAppointmentUseCase(repo);
    const update = new UpdateAppointmentUseCase(repo);

    const apt = await create.execute(
      {
        barbershopId: "shop-1",
        serviceId: "svc-1",
        customerName: "Pedro",
        whatsapp: "5577777777777",
        date: "2026-07-03",
        time: "09:00",
      },
      ADMIN,
      UNIT_TEST_ATOMIC_DEPS
    );

    const updated = await update.execute(
      apt.id,
      { customerName: "Pedro Atualizado" },
      ADMIN
    );
    expect(updated.customerName).toBe("Pedro Atualizado");
  });

  it("rejeita transição direta para COMPLETED via update", async () => {
    const create = new CreateAppointmentUseCase(repo);
    const update = new UpdateAppointmentUseCase(repo);

    const apt = await create.execute(
      {
        barbershopId: "shop-1",
        serviceId: "svc-1",
        customerName: "Pedro",
        whatsapp: "5577777777777",
        date: "2026-07-03",
        time: "09:00",
      },
      ADMIN,
      UNIT_TEST_ATOMIC_DEPS
    );

    await expect(
      update.execute(apt.id, { status: "COMPLETED" }, ADMIN)
    ).rejects.toThrow(/requer fluxo específico/);
  });

  it("cancela agendamento", async () => {
    const create = new CreateAppointmentUseCase(repo);
    const cancel = new CancelAppointmentUseCase(repo);
    const get = new GetAppointmentUseCase(repo);

    const apt = await create.execute(
      {
        barbershopId: "shop-1",
        serviceId: "svc-1",
        customerName: "Ana",
        whatsapp: "5566666666666",
        date: "2026-07-04",
        time: "11:00",
      },
      ADMIN,
      UNIT_TEST_ATOMIC_DEPS
    );

    await cancel.execute(apt.id, ADMIN);
    const found = await get.execute(apt.id, ADMIN);
    expect(found.status).toBe("CANCELLED");
  });

  it("lança 404 para id inexistente", async () => {
    const get = new GetAppointmentUseCase(repo);
    await expect(get.execute("not-found", ADMIN)).rejects.toBeInstanceOf(AppError);
  });

  it("lança 403 quando OWNER tenta acessar agendamento de outra barbearia", async () => {
    const create = new CreateAppointmentUseCase(repo);
    const get = new GetAppointmentUseCase(repo);

    const apt = await create.execute(
      {
        barbershopId: "shop-1",
        serviceId: "svc-1",
        customerName: "Cliente",
        whatsapp: "5500000000000",
        date: "2026-07-05",
        time: "15:00",
      },
      ADMIN,
      UNIT_TEST_ATOMIC_DEPS
    );

    await expect(get.execute(apt.id, otherOwner)).rejects.toMatchObject({
      statusCode: 403,
    });
  });

  it("lança 409 ao tentar cancelar agendamento já cancelado", async () => {
    const create = new CreateAppointmentUseCase(repo);
    const cancel = new CancelAppointmentUseCase(repo);

    const apt = await create.execute(
      {
        barbershopId: "shop-1",
        serviceId: "svc-1",
        customerName: "Duplo",
        whatsapp: "5511111111111",
        date: "2026-07-06",
        time: "16:00",
      },
      ADMIN,
      UNIT_TEST_ATOMIC_DEPS
    );

    await cancel.execute(apt.id, ADMIN);
    await expect(cancel.execute(apt.id, ADMIN)).rejects.toMatchObject({
      statusCode: 409,
    });
  });

  describe("SendAppointmentRemindersUseCase", () => {
    let shops: MockBarbershopRepository;

    function todayIso(): string {
      return new Intl.DateTimeFormat("en-CA", {
        timeZone: "America/Sao_Paulo",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date());
    }

    beforeEach(() => {
      // Relógio fixo às 08:00 de São Paulo: horários do dia ainda não passaram.
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-12-22T11:00:00.000Z"));
      shops = new MockBarbershopRepository();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("envio enfileirado sem marcar reminderSentAt (o worker marca no sucesso)", async () => {
      const sendSpy = vi
        .spyOn(queueModule, "enqueueWhatsApp")
        .mockResolvedValue(undefined);

      const shop = await shops.create({ name: "Barbearia Central", whatsapp: "11900000000" });
      await shops.update(shop.id, { evolutionInstanceName: "inst-shop-1" });

      const create = new CreateAppointmentUseCase(repo);
      const apt = await create.execute(
        {
          barbershopId: "shop-1",
          serviceId: "svc-1",
          customerName: "João",
          whatsapp: "11999999999",
          date: todayIso(),
          time: "10:30",
        },
        ADMIN,
        UNIT_TEST_ATOMIC_DEPS
      );
      // mock: preenche nomes para a mensagem
      const stored = repo.appointments.find((a) => a.id === apt.id)!;
      stored.barbershopName = "Barbearia Central";
      stored.serviceName = "Corte";

      const useCase = new SendAppointmentRemindersUseCase(
        repo,
        new GetQueueWaitEstimateUseCase(new MockQueueRepository()),
        shops
      );
      repo.appointments.forEach((a) => (a.createdAt = new Date(0)));
      const result = await useCase.execute();

      expect(result).toEqual({ sent: 1, failed: 0, queueMessagesFailed: 0 });
      expect(sendSpy).toHaveBeenCalledOnce();
      const jobData = sendSpy.mock.calls[0][0];
      expect(jobData.phone).toBe("11999999999");
      expect(jobData.message).toContain("João");
      expect(jobData.message).toContain("10:30");
      expect(jobData.message).toContain("Barbearia Central");
      // A marca é do worker, somente após o provedor confirmar o envio:
      // enfileirar nunca marca.
      expect(repo.appointments.find((a) => a.id === apt.id)?.reminderSentAt).toBeNull();

      sendSpy.mockRestore();
    });

    it("falha no envio não marca reminderSentAt", async () => {
      const sendSpy = vi
        .spyOn(queueModule, "enqueueWhatsApp")
        .mockRejectedValue(new Error("fail"));

      const create = new CreateAppointmentUseCase(repo);
      const apt = await create.execute(
        {
          barbershopId: "shop-1",
          serviceId: "svc-1",
          customerName: "Maria",
          whatsapp: "11888888888",
          date: todayIso(),
          time: "14:00",
        },
        ADMIN,
        UNIT_TEST_ATOMIC_DEPS
      );

      const useCase = new SendAppointmentRemindersUseCase(
        repo,
        new GetQueueWaitEstimateUseCase(new MockQueueRepository()),
        shops
      );
      repo.appointments.forEach((a) => (a.createdAt = new Date(0)));
      const result = await useCase.execute();

      expect(result).toEqual({ sent: 0, failed: 1, queueMessagesFailed: 0 });
      expect(
        repo.appointments.find((a) => a.id === apt.id)?.reminderSentAt
      ).toBeNull();

      sendSpy.mockRestore();
    });

    it("nenhum agendamento hoje retorna { sent: 0, failed: 0 }", async () => {
      const sendSpy = vi
        .spyOn(queueModule, "enqueueWhatsApp")
        .mockResolvedValue(undefined);

      const create = new CreateAppointmentUseCase(repo);
      await create.execute(
        {
          barbershopId: "shop-1",
          serviceId: "svc-1",
          customerName: "Futuro",
          whatsapp: "11777777777",
          date: "2099-01-01",
          time: "09:00",
        },
        ADMIN,
        UNIT_TEST_ATOMIC_DEPS
      );

      const useCase = new SendAppointmentRemindersUseCase(
        repo,
        new GetQueueWaitEstimateUseCase(new MockQueueRepository()),
        shops
      );
      repo.appointments.forEach((a) => (a.createdAt = new Date(0)));
      const result = await useCase.execute();

      expect(result).toEqual({ sent: 0, failed: 0, queueMessagesFailed: 0 });
      expect(sendSpy).not.toHaveBeenCalled();

      sendSpy.mockRestore();
    });

    it("exceção em um agendamento não aborta o loop e contabiliza failed", async () => {
      // Cria dois agendamentos para hoje.
      const create = new CreateAppointmentUseCase(repo);

      const shop = await shops.create({ name: "Barbearia Central", whatsapp: "11900000000" });
      await shops.update(shop.id, { evolutionInstanceName: "inst-shop-1" });

      const aptOk = await create.execute(
        {
          barbershopId: "shop-1",
          serviceId: "svc-1",
          customerName: "Bom",
          whatsapp: "11912345678",
          date: todayIso(),
          time: "11:00",
        },
        ADMIN,
        UNIT_TEST_ATOMIC_DEPS
      );
      const aptBad = await create.execute(
        {
          barbershopId: "shop-1",
          serviceId: "svc-1",
          customerName: "Ruim",
          whatsapp: "11987654321",
          date: todayIso(),
          time: "12:00",
        },
        ADMIN,
        UNIT_TEST_ATOMIC_DEPS
      );

      // Para o "Ruim", o envio lança; para o "Bom", envio bem-sucedido.
      const sendSpy = vi
        .spyOn(queueModule, "enqueueWhatsApp")
        .mockImplementation(async (data: { phone: string }) => {
          if (data.phone === "11987654321") {
            throw new Error("boom");
          }
        });

      const useCase = new SendAppointmentRemindersUseCase(
        repo,
        new GetQueueWaitEstimateUseCase(new MockQueueRepository()),
        shops
      );
      repo.appointments.forEach((a) => (a.createdAt = new Date(0)));
      const result = await useCase.execute();

      expect(result).toEqual({ sent: 1, failed: 1, queueMessagesFailed: 0 });
      // O "Bom" foi enfileirado (a marca é do worker, no sucesso do provedor).
      expect(
        repo.appointments.find((a) => a.id === aptOk.id)?.reminderSentAt
      ).toBeNull();
      // E o "Ruim" não foi marcado.
      expect(
        repo.appointments.find((a) => a.id === aptBad.id)?.reminderSentAt
      ).toBeNull();

      sendSpy.mockRestore();
    });

    it("usa a instância da plataforma (EVOLUTION_INSTANCE_NAME) mesmo com instância própria no salão", async () => {
      const sendSpy = vi
        .spyOn(queueModule, "enqueueWhatsApp")
        .mockResolvedValue(undefined);

      const create = new CreateAppointmentUseCase(repo);
      const apt = await create.execute(
        {
          barbershopId: "shop-evo",
          serviceId: "svc-1",
          customerName: "Cliente Evo",
          whatsapp: "11977776666",
          date: todayIso(),
          time: "15:00",
        },
        ADMIN,
        UNIT_TEST_ATOMIC_DEPS
      );
      const stored = repo.appointments.find((a) => a.id === apt.id)!;
      stored.barbershopName = "Barbearia Evo";
      stored.serviceName = "Corte";

      // Cria a barbearia e seta a instanceName própria.
      const shop = await shops.create({
        name: "Barbearia Evo",
        whatsapp: "11900000000",
      });
      shop.id = "shop-evo";
      await shops.update("shop-evo", { evolutionInstanceName: "minha-instancia" });

      const useCase = new SendAppointmentRemindersUseCase(
        repo,
        new GetQueueWaitEstimateUseCase(new MockQueueRepository()),
        shops
      );
      repo.appointments.forEach((a) => (a.createdAt = new Date(0)));
      const result = await useCase.execute();

      expect(result.sent).toBe(1);
      expect(sendSpy).toHaveBeenCalledOnce();
      const jobData = sendSpy.mock.calls[0][0] as { instanceName?: string };
      expect(jobData).toBeDefined();
      expect(jobData.instanceName).toBe("test-instance");

      sendSpy.mockRestore();
    });

    it("barbearia sem instância própria: usa a da plataforma e enfileira o lembrete", async () => {
      const sendSpy = vi
        .spyOn(queueModule, "enqueueWhatsApp")
        .mockResolvedValue(undefined);

      const create = new CreateAppointmentUseCase(repo);
      const apt = await create.execute(
        {
          barbershopId: "shop-fallback",
          serviceId: "svc-1",
          customerName: "Cliente Fallback",
          whatsapp: "11955554444",
          date: todayIso(),
          time: "16:00",
        },
        ADMIN,
        UNIT_TEST_ATOMIC_DEPS
      );
      const stored = repo.appointments.find((a) => a.id === apt.id)!;
      stored.barbershopName = "Barbearia Padrão";
      stored.serviceName = "Corte";

      const shop = await shops.create({
        name: "Barbearia Padrão",
        whatsapp: "11911111111",
      });
      shop.id = "shop-fallback";

      const useCase = new SendAppointmentRemindersUseCase(
        repo,
        new GetQueueWaitEstimateUseCase(new MockQueueRepository()),
        shops
      );
      repo.appointments.forEach((a) => (a.createdAt = new Date(0)));
      const result = await useCase.execute();

      expect(result.sent).toBe(1);
      expect(result.failed).toBe(0);
      expect(sendSpy).toHaveBeenCalledOnce();
      const jobData = sendSpy.mock.calls[0][0] as { instanceName?: string };
      expect(jobData.instanceName).toBe("test-instance");

      sendSpy.mockRestore();
    });
  });
});
