/// <reference types="vitest/globals" />

// Mocka o node-cron ANTES de importar o módulo sob teste.
const schedule = vi.hoisted(() =>
  vi.fn<(expression: string, handler: () => Promise<void>, options: { timezone: string }) => void>(),
);
vi.mock("node-cron", () => ({ default: { schedule } }));

// Mocka o SendAppointmentRemindersUseCase para podermos espiar/spy execute().
vi.mock("@/modules/appointments/useCases/appointmentUseCases", () => ({
  SendAppointmentRemindersUseCase: class {
    execute = vi.fn();
  },
}));

vi.mock("@/shared/infra/queue/redisConnection", () => ({
  getRedisConnection: vi.fn(() => ({})),
}));
vi.mock("@/shared/infra/redis/cronLock", () => ({
  spMinuteKey: () => "2026-12-22-09-00",
  withCronLock: vi.fn(async (_redis: unknown, _options: unknown, fn: () => Promise<void>) => fn()),
}));

import { container } from "tsyringe";
vi.mock("@/modules/appointments/services/notifyClientSchedule", () => ({
  retryPendingClientNotices: vi.fn().mockResolvedValue({ retried: 0, failed: 0 }),
}));

import { scheduleAppointmentReminders } from "./appointmentReminders.cron";

describe("scheduleAppointmentReminders", () => {
  const log = {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("registra cron.schedule com timezone America/Sao_Paulo e expressão */30 7-20 * * *", () => {
    scheduleAppointmentReminders(log);

    expect(schedule).toHaveBeenCalledTimes(1);
    const args = schedule.mock.calls[0];
    expect(args[0]).toBe("*/30 7-20 * * *");
    expect(args[2]).toEqual({ timezone: "America/Sao_Paulo" });
    expect(typeof args[1]).toBe("function");

    // Confirma que o log de "agendado" foi emitido.
    expect(log.info).toHaveBeenCalledWith(
      { schedule: "*/30 7-20 * * *", timezone: "America/Sao_Paulo" },
      "Cron de lembretes de agendamento agendado"
    );
  });

  it("erro lançado pelo use case é capturado e logado, sem propagar", async () => {
    const useCase = {
      execute: vi.fn().mockRejectedValue(new Error("boom")),
    };
    vi.spyOn(container, "resolve").mockReturnValue(useCase);

    scheduleAppointmentReminders(log);

    // Pega a função handler passada ao cron.schedule e executa.
    const handler = schedule.mock.calls[0][1];
    // Não deve rejeitar — deve tratar internamente.
    await expect(handler()).resolves.toBeUndefined();

    expect(useCase.execute).toHaveBeenCalledTimes(1);
    expect(log.error).toHaveBeenCalledWith(
      { err: expect.any(Error) },
      "Falha ao rodar cron de lembretes de agendamento"
    );
  });

  it("em sucesso, loga o resultado sem chamar log.error", async () => {
    const result = { sent: 3, failed: 0 };
    const useCase = { execute: vi.fn().mockResolvedValue(result) };
    vi.spyOn(container, "resolve").mockReturnValue(useCase);

    scheduleAppointmentReminders(log);

    const handler = schedule.mock.calls[0][1];
    await expect(handler()).resolves.toBeUndefined();

    expect(useCase.execute).toHaveBeenCalledTimes(1);
    expect(log.info).toHaveBeenCalledWith(
      result,
      "Lembretes de agendamento do dia enviados"
    );
    expect(log.error).not.toHaveBeenCalled();
  });
});
