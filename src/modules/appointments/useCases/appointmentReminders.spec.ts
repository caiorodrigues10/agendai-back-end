import "reflect-metadata";
import { describe, expect, it, vi } from "vitest";
import { SendAppointmentRemindersUseCase } from "./appointmentReminders";

vi.mock("@/shared/infra/queue", () => ({ enqueueWhatsApp: vi.fn() }));
vi.mock("@/modules/notifications/services/notificationDeliveryService", () => ({
  getNotificationV2Mode: () => "disabled",
}));

describe("Consultas dos lembretes", () => {
  it("calcula a espera uma vez por salão e mantém o envio por agendamento", async () => {
    const appointment = {
      date: new Date("2027-01-01T00:00:00Z"),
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
    expect(repo.markReminderSent).toHaveBeenCalledTimes(3);
  });
});
