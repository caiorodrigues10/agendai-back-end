/// <reference types="vitest/globals" />

const cronScheduleMock = vi.hoisted(() => vi.fn());
const withCronLockMock = vi.hoisted(() => vi.fn());
const runOwnerBotPushesMock = vi.hoisted(() => vi.fn());
const runLateAppointmentAlertsMock = vi.hoisted(() => vi.fn());
const runDepositExpirationMock = vi.hoisted(() => vi.fn());

vi.mock("node-cron", () => ({
  default: { schedule: cronScheduleMock },
}));

vi.mock("@/config/env", () => ({
  env: {
    cronSchedules: {
      depositExpiration: "*/11 * * * *",
      ownerBotPush: "*/12 * * * *",
      lateAppointmentsAlert: "*/13 * * * *",
      postPublisher: "*/14 * * * *",
    },
  },
}));

vi.mock("@/shared/infra/queue/redisConnection", () => ({
  getRedisConnection: vi.fn(() => ({})),
}));

vi.mock("@/shared/infra/redis/cronLock", () => ({
  spMinuteKey: vi.fn(() => "2026-12-13-10-05"),
  withCronLock: (...args: unknown[]) => withCronLockMock(...args),
}));

vi.mock("@/shared/utils/correlationContext", () => ({
  withCronCorrelation: vi.fn((_job: string, fn: () => Promise<void>) => fn),
}));

vi.mock("@/modules/whatsappOwnerBot/ownerBotPush", () => ({
  runOwnerBotPushes: (...args: unknown[]) => runOwnerBotPushesMock(...args),
}));

vi.mock(
  "@/modules/appointments/useCases/notifyLate/NotifyLateAppointmentsUseCase",
  () => ({
    runLateAppointmentAlerts: (...args: unknown[]) =>
      runLateAppointmentAlertsMock(...args),
  }),
);

vi.mock("@/modules/deposits/depositUseCases", () => ({
  DepositUseCases: class {
    runDepositExpiration = (...args: unknown[]) =>
      runDepositExpirationMock(...args);
  },
}));

import { scheduleDepositExpiration } from "@/modules/deposits/jobs/depositExpirationJob";
import { scheduleLateAppointmentsAlert } from "./lateAppointmentsAlert.cron";
import { scheduleOwnerBotPush } from "./ownerBotPush.cron";

const log = {
  info: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
};

describe("agendas configuráveis dos crons frequentados", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    withCronLockMock.mockImplementation(
      async (
        _redis: unknown,
        _options: unknown,
        fn: (ctx: { isLockHeld: () => boolean }) => Promise<void>,
      ) => fn({ isLockHeld: () => true }),
    );
    runOwnerBotPushesMock.mockResolvedValue({
      briefing: 0,
      summary: 0,
      skipped: 0,
    });
    runLateAppointmentAlertsMock.mockResolvedValue({
      scanned: 0,
      sent: 0,
      skipped: 0,
      failed: 0,
      byLevel: { l1: 0, l2: 0, l3: 0 },
    });
    runDepositExpirationMock.mockResolvedValue({ expired: 0, cancelled: 0 });
  });

  it("usa a agenda de expiração de depósitos e uma chave por slot real", async () => {
    scheduleDepositExpiration(log);

    expect(cronScheduleMock).toHaveBeenCalledTimes(1);
    expect(cronScheduleMock.mock.calls[0]?.[0]).toBe("*/11 * * * *");
    const handler = cronScheduleMock.mock.calls[0]?.[1] as () => Promise<void>;
    await handler();

    expect(withCronLockMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        jobName: "deposit-expiration",
        scheduledKey: "2026-12-13-10-05",
      }),
      expect.any(Function),
    );
    expect(runDepositExpirationMock).toHaveBeenCalledTimes(1);
  });

  it("usa a agenda de push do assistente", async () => {
    scheduleOwnerBotPush(log);

    expect(cronScheduleMock.mock.calls[0]?.[0]).toBe("*/12 * * * *");
    const handler = cronScheduleMock.mock.calls[0]?.[1] as () => Promise<void>;
    await handler();

    expect(withCronLockMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        jobName: "owner-bot-push",
        scheduledKey: "2026-12-13-10-05",
      }),
      expect.any(Function),
    );
    expect(runOwnerBotPushesMock).toHaveBeenCalledTimes(1);
  });

  it("usa a agenda de alertas de atraso", async () => {
    scheduleLateAppointmentsAlert(log);

    expect(cronScheduleMock.mock.calls[0]?.[0]).toBe("*/13 * * * *");
    const handler = cronScheduleMock.mock.calls[0]?.[1] as () => Promise<void>;
    await handler();

    expect(withCronLockMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        jobName: "late-appointments-alert",
        scheduledKey: "2026-12-13-10-05",
      }),
      expect.any(Function),
    );
    expect(runLateAppointmentAlertsMock).toHaveBeenCalledTimes(1);
  });
});
