/// <reference types="vitest/globals" />

import {
  parseEnv,
  parsePostRenderEnv,
  parsePostsEnabled,
  parseStorageEnv,
} from "./env";

describe("parseEnv", () => {
  it("aplica defaults quando as variáveis estão ausentes", () => {
    const env = parseEnv({});

    expect(env.port).toBe(3333);
    expect(env.processRole).toBe("all");
    expect(env.dbPoolMax).toBe(10);
    expect(env.dbIdleTimeoutMs).toBe(30_000);
    expect(env.dbConnectionTimeoutMs).toBe(10_000);
    expect(env.redisUrl).toBeUndefined();
    expect(env.notificationV2Mode).toBe("disabled");
    expect(env.redisConnectTimeoutMs).toBe(10_000);
    expect(env.redisCommandTimeoutMs).toBe(2_000);
    expect(env.redisApiMaxRetriesPerRequest).toBe(1);
    expect(env.shutdownDrainTimeoutMs).toBe(20_000);
    // Módulo de Posts: default DESLIGADO.
    expect(env.postsEnabled).toBe(false);
    expect(env.logRetentionDays).toEqual({
      aiIntentLogs: 60,
      emailDeliveryLogs: 60,
      notificationProviderEvents: 60,
      dailyWeatherLogs: 366,
      ownerBotActionLogs: 90,
      showcaseEvents: 60,
      trafficHourly: 90,
      aiConversations: 180,
    });
    expect(env.cronSchedules).toEqual({
      depositExpiration: "*/5 * * * *",
      ownerBotPush: "*/5 * * * *",
      lateAppointmentsAlert: "*/5 * * * *",
      postPublisher: "*/5 * * * *",
    });
  });

  it("coage PORT para inteiro dentro da faixa", () => {
    expect(parseEnv({ PORT: "8080" }).port).toBe(8080);
    expect(parseEnv({ PORT: "" }).port).toBe(3333);
  });

  it.each(["0", "65536", "abc", "NaN", "3.5"])("rejeita PORT=%s", (port) => {
    expect(() => parseEnv({ PORT: port })).toThrow(/Configuração inválida/);
  });

  it("valida inteiros de pool e timeouts de banco", () => {
    expect(() => parseEnv({ DB_POOL_MAX: "0" })).toThrow(/DB_POOL_MAX/);
    expect(() => parseEnv({ DB_IDLE_TIMEOUT_MS: "abc" })).toThrow(/DB_IDLE_TIMEOUT_MS/);
    expect(() => parseEnv({ DB_CONNECTION_TIMEOUT_MS: "-1" })).toThrow(
      /DB_CONNECTION_TIMEOUT_MS/
    );
    expect(parseEnv({ DB_POOL_MAX: "25" }).dbPoolMax).toBe(25);
  });

  it.each([
    ["redis://localhost:6379"],
    ["rediss://default:secret@host:6379"],
    ["redis://user:pass@upstash.io:6379"],
  ])("aceita REDIS_URL=%s", (redisUrl) => {
    expect(parseEnv({ REDIS_URL: redisUrl }).redisUrl).toBe(redisUrl);
  });

  it.each(["http://localhost:6379", "localhost:6379", "redis-cached://x"])(
    "rejeita REDIS_URL=%s",
    (redisUrl) => {
      expect(() => parseEnv({ REDIS_URL: redisUrl })).toThrow(/REDIS_URL/);
    }
  );

  it("trata REDIS_URL vazia como ausente", () => {
    expect(parseEnv({ REDIS_URL: "" }).redisUrl).toBeUndefined();
  });

  it("não ecoa o valor de REDIS_URL na mensagem de erro", () => {
    expect(() => parseEnv({ REDIS_URL: "ftp://segredo-super-secreto" })).not.toThrow(
      /segredo-super-secreto/
    );
  });

  it("valida NOTIFICATION_V2_MODE", () => {
    expect(parseEnv({ NOTIFICATION_V2_MODE: "shadow" }).notificationV2Mode).toBe("shadow");
    expect(() => parseEnv({ NOTIFICATION_V2_MODE: "activee" })).toThrow(
      /NOTIFICATION_V2_MODE/
    );
  });

  it("valida os timeouts de Redis sem aceitar NaN", () => {
    expect(parseEnv({ REDIS_COMMAND_TIMEOUT_MS: "1500" }).redisCommandTimeoutMs).toBe(1500);
    expect(() => parseEnv({ REDIS_COMMAND_TIMEOUT_MS: "NaN" })).toThrow(
      /REDIS_COMMAND_TIMEOUT_MS/
    );
    expect(() => parseEnv({ REDIS_CONNECT_TIMEOUT_MS: "0" })).toThrow(
      /REDIS_CONNECT_TIMEOUT_MS/
    );
    expect(() => parseEnv({ REDIS_API_MAX_RETRIES_PER_REQUEST: "abc" })).toThrow(
      /REDIS_API_MAX_RETRIES_PER_REQUEST/
    );
  });

  it("limita o timeout de drenagem abaixo do stop_grace_period de 30s", () => {
    expect(parseEnv({ SHUTDOWN_DRAIN_TIMEOUT_MS: "25000" }).shutdownDrainTimeoutMs).toBe(
      25_000
    );
    expect(() => parseEnv({ SHUTDOWN_DRAIN_TIMEOUT_MS: "40000" })).toThrow(
      /SHUTDOWN_DRAIN_TIMEOUT_MS/
    );
  });

  it("falha o boot com PROCESS_ROLE inválido em produção", () => {
    expect(() => parseEnv({ NODE_ENV: "production", PROCESS_ROLE: "api-server" })).toThrow(
      /PROCESS_ROLE/
    );
  });

  it("avisa e usa o default para PROCESS_ROLE inválido fora de produção", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const env = parseEnv({ NODE_ENV: "development", PROCESS_ROLE: "api-server" });

    expect(env.processRole).toBe("all");
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("PROCESS_ROLE"));
    warn.mockRestore();
  });

  it("aceita PROCESS_ROLE válidos sem avisar", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    expect(parseEnv({ NODE_ENV: "production", PROCESS_ROLE: "worker" }).processRole).toBe(
      "worker"
    );
    expect(parseEnv({ NODE_ENV: "production", PROCESS_ROLE: " ALL " }).processRole).toBe(
      "all"
    );
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("agrupa múltiplos erros em uma única mensagem", () => {
    expect(() => parseEnv({ PORT: "0", DB_POOL_MAX: "0" })).toThrow(/PORT[\s\S]*DB_POOL_MAX/);
  });

  it("valida a configuração do pool de render", () => {
    const defaults = parsePostRenderEnv({});
    expect(defaults.POST_RENDER_WORKERS).toBeGreaterThanOrEqual(1);
    expect(defaults.POST_RENDER_TIMEOUT_MS).toBe(15_000);
    expect(defaults.POST_RENDER_WARM).toBe(true);

    expect(
      parsePostRenderEnv({
        POST_RENDER_WORKERS: "8",
        POST_RENDER_TIMEOUT_MS: "30000",
        POST_RENDER_WARM: "0",
      }),
    ).toMatchObject({
      POST_RENDER_WORKERS: 8,
      POST_RENDER_TIMEOUT_MS: 30_000,
      POST_RENDER_WARM: false,
    });
    expect(() => parsePostRenderEnv({ POST_RENDER_WORKERS: "0" })).toThrow(
      /POST_RENDER_WORKERS/,
    );
    expect(() => parsePostRenderEnv({ POST_RENDER_TIMEOUT_MS: "999" })).toThrow(
      /POST_RENDER_TIMEOUT_MS/,
    );
    expect(() => parsePostRenderEnv({ POST_RENDER_WARM: "true" })).toThrow(
      /POST_RENDER_WARM/,
    );
  });

  it("trata credenciais de storage ausentes ou vazias como opcionais", () => {
    const defaults = parseStorageEnv({});
    expect(defaults.CLOUDINARY_CLOUD_NAME).toBeUndefined();
    expect(defaults.GCS_BUCKET_NAME).toBeUndefined();
    expect(
      parseStorageEnv({
        CLOUDINARY_CLOUD_NAME: "cloud",
        GCS_BUCKET_NAME: "bucket",
        GCS_CREDENTIALS_JSON: "credential-json",
      }),
    ).toMatchObject({
      CLOUDINARY_CLOUD_NAME: "cloud",
      GCS_BUCKET_NAME: "bucket",
      GCS_CREDENTIALS_JSON: "credential-json",
    });
  });

  describe("retenção e agendas dos crons", () => {
    it("aceita overrides válidos de retenção e agenda", () => {
      const parsed = parseEnv({
        RETENTION_AI_INTENT_LOGS_DAYS: "30",
        RETENTION_OWNER_BOT_ACTION_LOGS_DAYS: "120",
        RETENTION_TRAFFIC_HOURLY_DAYS: "60",
        RETENTION_AI_CONVERSATIONS_DAYS: "90",
        CRON_DEPOSIT_EXPIRATION_SCHEDULE: "*/2 * * * *",
        CRON_OWNER_BOT_PUSH_SCHEDULE: "0 * * * *",
        CRON_LATE_APPOINTMENTS_ALERT_SCHEDULE: "*/10 * * * *",
        CRON_POST_PUBLISHER_SCHEDULE: "*/5 * * * *",
      });

      expect(parsed.logRetentionDays.aiIntentLogs).toBe(30);
      expect(parsed.logRetentionDays.ownerBotActionLogs).toBe(120);
      expect(parsed.logRetentionDays.trafficHourly).toBe(60);
      expect(parsed.logRetentionDays.aiConversations).toBe(90);
      expect(parsed.cronSchedules.depositExpiration).toBe("*/2 * * * *");
      expect(parsed.cronSchedules.ownerBotPush).toBe("0 * * * *");
      expect(parsed.cronSchedules.lateAppointmentsAlert).toBe("*/10 * * * *");
    });

    it("mantém a janela meteorológica de 365 dias", () => {
      expect(() => parseEnv({ RETENTION_DAILY_WEATHER_LOGS_DAYS: "365" })).toThrow(
        /RETENTION_DAILY_WEATHER_LOGS_DAYS/,
      );
      expect(
        parseEnv({ RETENTION_DAILY_WEATHER_LOGS_DAYS: "366" }).logRetentionDays
          .dailyWeatherLogs,
      ).toBe(366);
    });

    it("rejeita retenção e agenda inválidas", () => {
      expect(() => parseEnv({ RETENTION_AI_INTENT_LOGS_DAYS: "0" })).toThrow(
        /RETENTION_AI_INTENT_LOGS_DAYS/,
      );
      expect(() =>
        parseEnv({ CRON_DEPOSIT_EXPIRATION_SCHEDULE: "a cada cinco minutos" }),
      ).toThrow(/CRON_DEPOSIT_EXPIRATION_SCHEDULE/);
      expect(() =>
        parseEnv({ CRON_DEPOSIT_EXPIRATION_SCHEDULE: "99 * * * *" }),
      ).toThrow(/CRON_DEPOSIT_EXPIRATION_SCHEDULE/);
    });
  });

  describe("POSTS_ENABLED (módulo de Posts)", () => {
    it("default é DESLIGADO (flag ausente ou vazia)", () => {
      expect(parsePostsEnabled({})).toBe(false);
      expect(parsePostsEnabled({ POSTS_ENABLED: "" })).toBe(false);
      expect(parseEnv({}).postsEnabled).toBe(false);
    });

    it.each(["true", "TRUE", "  true  "])(
      "POSTS_ENABLED=%s LIGA o módulo",
      (value) => {
        expect(parsePostsEnabled({ POSTS_ENABLED: value })).toBe(true);
        expect(parseEnv({ POSTS_ENABLED: value }).postsEnabled).toBe(true);
      }
    );

    it.each(["false", "FALSE", "false ", "0", "1"])(
      "POSTS_ENABLED=%s mantém o módulo desligado",
      (value) => {
        expect(parsePostsEnabled({ POSTS_ENABLED: value })).toBe(false);
        expect(parseEnv({ POSTS_ENABLED: value }).postsEnabled).toBe(false);
      }
    );

    it("valor inválido falha o boot com mensagem clara", () => {
      expect(() => parsePostsEnabled({ POSTS_ENABLED: "sim" })).toThrow(
        /POSTS_ENABLED/,
      );
      expect(() => parseEnv({ POSTS_ENABLED: "ligado" })).toThrow(
        /Configuração inválida/,
      );
    });
  });
});
