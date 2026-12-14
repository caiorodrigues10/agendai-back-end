/// <reference types="vitest/globals" />

const cronScheduleMock = vi.hoisted(() => vi.fn());

vi.mock("node-cron", () => ({
  default: { schedule: cronScheduleMock },
}));

vi.mock("@/shared/infra/queue/redisConnection", () => ({
  getRedisConnection: vi.fn(() => ({})),
}));

vi.mock("@/shared/infra/redis/cronLock", () => ({
  spDateKey: vi.fn(() => "2026-12-13"),
  withCronLock: vi.fn(
    async (
      _redis: unknown,
      _options: unknown,
      fn: (ctx: { isLockHeld: () => boolean }) => Promise<void>,
    ) => fn({ isLockHeld: () => true }),
  ),
}));

vi.mock("@/shared/utils/correlationContext", () => ({
  withCronCorrelation: vi.fn((_job: string, fn: () => Promise<void>) => fn),
}));

const prismaMock = vi.hoisted(() => ({
  $executeRawUnsafe: vi.fn(),
  notificationOutbox: { deleteMany: vi.fn() },
}));

vi.mock("@/libs/prismaClient", () => ({ prisma: prismaMock }));

vi.mock("@/config/env", () => ({
  env: {
    logRetentionDays: {
      aiIntentLogs: 60,
      emailDeliveryLogs: 60,
      notificationProviderEvents: 60,
      dailyWeatherLogs: 366,
      ownerBotActionLogs: 90,
      showcaseEvents: 60,
      trafficHourly: 90,
      aiConversations: 180,
    },
  },
}));

import {
  buildCleanTableSql,
  cleanTable,
  CLEANUP_ORDER,
  retentionCutoff,
  retentionDaysFor,
  runCleanOldLogs,
  scheduleCleanOldLogs,
} from "./cleanOldLogs.cron";

describe("cleanOldLogs — retenção de logs", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.$executeRawUnsafe.mockResolvedValue(0);
    prismaMock.notificationOutbox.deleteMany.mockResolvedValue({ count: 0 });
  });

  it.each(["audit_logs", "access_logs", "error_logs"] as const)(
    'usa a coluna real "createdAt" (citada) em %s',
    (table) => {
      const sql = buildCleanTableSql(table);

      // Sem aspas o Postgres dobra o identificador para "createdat" e a query
      // falha com 42703 — por isso a coluna precisa vir entre aspas duplas.
      expect(sql).toContain(`FROM ${table} WHERE "createdAt" < $1`);
      expect(sql).not.toMatch(/WHERE\s+createdAt\s*</);
      expect(sql).not.toContain("created_at");
      expect(sql).toContain("LIMIT 1000");
    },
  );

  it.each([
    ["ai_intent_logs", '"loggedAt"'],
    ["email_delivery_logs", '"createdAt"'],
    ["notification_provider_events", '"createdAt"'],
    ["daily_weather_logs", '"date"'],
    ["owner_bot_action_logs", '"createdAt"'],
    ["showcase_events", '"createdAt"'],
  ] as const)("usa a coluna certa em %s", (table, column) => {
    const sql = buildCleanTableSql(table);
    expect(sql).toContain(`FROM ${table} WHERE ${column} < $1`);
    expect(sql).toContain("WHERE id IN (SELECT id FROM");
  });

  it("apaga apenas conversas da IA encerradas", () => {
    const sql = buildCleanTableSql("ai_conversations");

    expect(sql).toContain(
      `status IN ('CLOSED', 'EXPIRED') AND "lastMessageAt" < $1`,
    );
    expect(sql).toContain("WHERE id IN (SELECT id FROM ai_conversations");
  });

  it.each(["site_traffic_hourly", "salon_traffic_hourly"] as const)(
    "%s não tem coluna id e apaga por ctid",
    (table) => {
      const sql = buildCleanTableSql(table);
      expect(sql).toContain("WHERE ctid IN (SELECT ctid FROM");
      expect(sql).toContain('"day" < $1');
    },
  );

  it("exclui em lotes até esvaziar e soma o total removido", async () => {
    prismaMock.$executeRawUnsafe
      .mockResolvedValueOnce(1000)
      .mockResolvedValueOnce(1000)
      .mockResolvedValueOnce(7);

    const total = await cleanTable("audit_logs");

    expect(total).toBe(2007);
    expect(prismaMock.$executeRawUnsafe).toHaveBeenCalledTimes(3);
    const [sql, cutoff] = prismaMock.$executeRawUnsafe.mock.calls[0];
    expect(sql).toContain('WHERE "createdAt" < $1');
    expect(cutoff).toBeInstanceOf(Date);
  });

  it("para no primeiro lote que não enche", async () => {
    prismaMock.$executeRawUnsafe.mockResolvedValueOnce(3);

    expect(await cleanTable("access_logs")).toBe(3);
    expect(prismaMock.$executeRawUnsafe).toHaveBeenCalledTimes(1);
  });

  it("recusa tabela fora da allowlist antes de tocar no banco", async () => {
    await expect(cleanTable("users")).rejects.toThrow("Tabela não permitida: users");
    expect(prismaMock.$executeRawUnsafe).not.toHaveBeenCalled();
  });

  it("usa seis meses calendáricos para os logs LGPD", () => {
    const cutoff = retentionCutoff(
      "audit_logs",
      new Date("2026-08-31T12:34:56.000Z"),
    );

    expect(cutoff).toEqual(new Date("2026-02-28T12:34:56.000Z"));
    expect(retentionDaysFor("audit_logs")).toBeNull();
    expect(retentionDaysFor("access_logs")).toBeNull();
    expect(retentionDaysFor("error_logs")).toBeNull();
  });

  it("usa os defaults configuráveis por tabela", () => {
    expect(retentionDaysFor("ai_intent_logs")).toBe(60);
    expect(retentionDaysFor("email_delivery_logs")).toBe(60);
    expect(retentionDaysFor("notification_provider_events")).toBe(60);
    expect(retentionDaysFor("daily_weather_logs")).toBe(366);
    expect(retentionDaysFor("owner_bot_action_logs")).toBe(90);
    expect(retentionDaysFor("showcase_events")).toBe(60);
    expect(retentionDaysFor("site_traffic_hourly")).toBe(90);
    expect(retentionDaysFor("salon_traffic_hourly")).toBe(90);
    expect(retentionDaysFor("ai_conversations")).toBe(180);
  });

  it("usa data civil no fuso do salão para colunas @db.Date", () => {
    const now = new Date("2026-12-13T01:00:00.000Z");
    const trafficCutoff = retentionCutoff("site_traffic_hourly", now);
    const weatherCutoff = retentionCutoff("daily_weather_logs", now);

    expect(trafficCutoff).toBe("2026-09-13");
    expect(weatherCutoff).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("interrompe entre tabelas quando o lock é perdido", async () => {
    let checks = 0;
    const ctx = {
      isLockHeld: () => {
        checks += 1;
        return checks === 1;
      },
    };

    const result = await runCleanOldLogs(ctx);

    expect(result.lockLost).toBe(true);
    expect(Object.keys(result.removed)).toEqual(["audit_logs"]);
    expect(prismaMock.$executeRawUnsafe).toHaveBeenCalledTimes(1);
    expect(prismaMock.notificationOutbox.deleteMany).not.toHaveBeenCalled();
  });

  it("limpa todas as tabelas e os payloads vencidos com o lock mantido", async () => {
    const result = await runCleanOldLogs({ isLockHeld: () => true });

    expect(result.lockLost).toBe(false);
    expect(Object.keys(result.removed)).toEqual(CLEANUP_ORDER);
    expect(prismaMock.$executeRawUnsafe).toHaveBeenCalledTimes(CLEANUP_ORDER.length);
    expect(prismaMock.notificationOutbox.deleteMany).toHaveBeenCalledTimes(1);
  });

  it("mantém o cron diário de limpeza", () => {
    scheduleCleanOldLogs();

    expect(cronScheduleMock).toHaveBeenCalledTimes(1);
    expect(cronScheduleMock.mock.calls[0]?.[0]).toBe("0 3 * * *");
  });
});
