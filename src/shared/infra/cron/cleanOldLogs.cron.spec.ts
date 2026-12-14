/// <reference types="vitest/globals" />

vi.mock("node-cron", () => {
  const cron = { schedule: vi.fn() };
  return { default: cron };
});

vi.mock("@/shared/infra/queue/redisConnection", () => ({
  getRedisConnection: vi.fn(() => ({})),
}));

vi.mock("@/shared/infra/redis/cronLock", () => ({
  spDateKey: vi.fn(() => "2026-10-09"),
  withCronLock: vi.fn(async (_redis: unknown, _options: unknown, fn: () => Promise<void>) => fn()),
}));

vi.mock("@/shared/utils/correlationContext", () => ({
  withCronCorrelation: vi.fn((_job: string, fn: () => Promise<void>) => fn),
}));

const prismaMock = vi.hoisted(() => ({
  $executeRawUnsafe: vi.fn(),
  notificationOutbox: { deleteMany: vi.fn() },
}));

vi.mock("@/libs/prismaClient", () => ({ prisma: prismaMock }));

import { buildCleanTableSql, cleanTable, retentionDaysFor } from "./cleanOldLogs.cron";

describe("cleanOldLogs — limpeza de logs (LGPD)", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each(["audit_logs", "access_logs", "error_logs"] as const)(
    "usa a coluna real \"createdAt\" (citada) em %s",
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
    ["ai_conversations", '"lastMessageAt"'],
    ["email_delivery_logs", '"createdAt"'],
    ["showcase_events", '"createdAt"'],
    ["notification_provider_events", '"createdAt"'],
    ["owner_bot_action_logs", '"createdAt"'],
  ] as const)("usa a coluna certa em %s", (table, column) => {
    const sql = buildCleanTableSql(table);
    expect(sql).toContain(`FROM ${table} WHERE ${column} < $1`);
    expect(sql).toContain("WHERE id IN (SELECT id FROM");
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

  describe("retenção configurável", () => {
    afterEach(() => {
      delete process.env.RETENTION_DAYS_AI_INTENT_LOGS;
    });

    it("usa o padrão quando a env não existe", () => {
      expect(retentionDaysFor("ai_intent_logs")).toBe(365);
      expect(retentionDaysFor("owner_bot_action_logs")).toBe(90);
      expect(retentionDaysFor("notification_provider_events")).toBe(60);
    });

    it("aceita override válido por env", () => {
      process.env.RETENTION_DAYS_AI_INTENT_LOGS = "30";
      expect(retentionDaysFor("ai_intent_logs")).toBe(30);
    });

    it("ignora valor inválido e volta ao padrão", () => {
      process.env.RETENTION_DAYS_AI_INTENT_LOGS = "0";
      expect(retentionDaysFor("ai_intent_logs")).toBe(365);
      process.env.RETENTION_DAYS_AI_INTENT_LOGS = "abc";
      expect(retentionDaysFor("ai_intent_logs")).toBe(365);
    });
  });
});