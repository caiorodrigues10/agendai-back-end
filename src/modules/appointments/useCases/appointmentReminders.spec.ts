import "reflect-metadata";
import { describe, expect, it, vi } from "vitest";
import { SendAppointmentRemindersUseCase } from "./appointmentReminders";
import { enqueueWhatsApp } from "@/shared/infra/queue";

vi.mock("@/shared/infra/queue", () => ({ enqueueWhatsApp: vi.fn() }));
vi.mock("@/modules/notifications/services/notificationDeliveryService", () => ({
  getNotificationV2Mode: () => "disabled",
}));

describe("Consultas dos lembretes", () => {
  it("calcula a espera uma vez por salão e mantém o envio por agendamento", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-22T11:00:00.000Z"));
    const todaySp = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(
      new Date(),
    );
    const appointment = {
      date: new Date(`${todaySp}T00:00:00Z`),
      time: "10:00",
      customerName: "Cliente",
      whatsapp: "5511999999999",
      serviceName: "Corte",
    };
    const repo = {
      findConfirmedForReminderToday: vi.fn(async () => [
        { ...appointment, id: "1", barbershopId: "a" },
        { ...appointment, id: "2", barbershopId: "a" },
        { ...appointment, id: "3", barbershopId: "b" },
      ]),
      markReminderSent: vi.fn(),
    };
    const estimates = {
      execute: vi.fn(async () => ({ peopleAhead: 0, estimatedWaitMinutes: 0, items: [] })),
    };
    const shops = { findById: vi.fn(async () => ({ evolutionInstanceName: "instance" })) };
    const result = await new SendAppointmentRemindersUseCase(
      repo as never,
      estimates as never,
      shops as never
    ).execute();
    expect(result.sent).toBe(3);
    expect(estimates.execute).toHaveBeenCalledTimes(2);
    expect(shops.findById).toHaveBeenCalledTimes(2);
    // A marca de lembrete enviado é do worker, só após o provedor confirmar.
    expect(repo.markReminderSent).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("na véspera usa chave própria e, no dia, ignora horário que já passou", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-22T21:00:00.000Z")); // 18:00 em São Paulo
    vi.mocked(enqueueWhatsApp).mockClear();
    const base = { barbershopId: "a", customerName: "Cliente", whatsapp: "5511999999999", time: "10:00" };
    const repo = {
      findConfirmedForReminderToday: vi.fn(async () => [
        { ...base, id: "1", date: new Date("2026-12-22T00:00:00Z") },
      ]),
      findConfirmedForReminderTomorrow: vi.fn(async () => [
        { ...base, id: "2", date: new Date("2026-12-23T00:00:00Z") },
      ]),
    };
    const estimates = {
      execute: vi.fn(async () => ({ peopleAhead: 0, estimatedWaitMinutes: 0, items: [] })),
    };
    const shops = { findById: vi.fn(async () => ({ evolutionInstanceName: "instance" })) };
    const useCase = new SendAppointmentRemindersUseCase(repo as never, estimates as never, shops as never);

    expect((await useCase.execute("today")).sent).toBe(0);
    expect((await useCase.execute("tomorrow")).sent).toBe(1);
    expect(vi.mocked(enqueueWhatsApp).mock.calls[0][0].deduplicationKey).toBe(
      "reminder-eve:2:2026-12-23:10:00"
    );
    vi.useRealTimers();
  });
});
