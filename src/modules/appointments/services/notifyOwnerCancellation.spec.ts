/// <reference types="vitest/globals" />

const mocks = vi.hoisted(() => ({
  barbershopFindUnique: vi.fn(),
  notificationPreferenceFindUnique: vi.fn(),
  notificationSuppressionFindFirst: vi.fn(),
  enqueueWhatsApp: vi.fn(),
  getPlatformWhatsAppSettings: vi.fn(),
  hasOwnerBotAccess: vi.fn(),
  findActiveOwnerRecipientsByShop: vi.fn(),
  evaluateAccess: vi.fn(),
  getPreferences: vi.fn(),
  loggerCalls: [] as Array<{ level: string; obj: Record<string, unknown>; msg?: string }>,
}));

vi.mock("@/libs/prismaClient", () => ({
  prisma: {
    barbershop: { findUnique: mocks.barbershopFindUnique },
    notificationPreference: { findUnique: mocks.notificationPreferenceFindUnique },
    notificationSuppression: { findFirst: mocks.notificationSuppressionFindFirst },
  },
}));

vi.mock("@/shared/infra/queue", () => ({
  enqueueWhatsApp: mocks.enqueueWhatsApp,
}));

vi.mock("@/shared/services/platformWhatsAppSettings", () => ({
  getPlatformWhatsAppSettings: mocks.getPlatformWhatsAppSettings,
}));

vi.mock("@/modules/whatsappOwnerBot/ownerBotSubscription", () => ({
  hasOwnerBotAccess: mocks.hasOwnerBotAccess,
}));

vi.mock("@/modules/whatsappOwnerBot/ownerBotRepository", () => ({
  OwnerBotRepository: class {
    findActiveOwnerRecipientsByShop = mocks.findActiveOwnerRecipientsByShop;
    getPreferences = mocks.getPreferences;
  },
}));

vi.mock("@/shared/utils/logger", () => ({
  getModuleLogger: () => ({
    info: (obj: Record<string, unknown>, msg?: string) => {
      mocks.loggerCalls.push({ level: "info", obj, msg });
    },
    warn: (obj: Record<string, unknown>, msg?: string) => {
      mocks.loggerCalls.push({ level: "warn", obj, msg });
    },
    error: (obj: Record<string, unknown>, msg?: string) => {
      mocks.loggerCalls.push({ level: "error", obj, msg });
    },
    debug: () => {},
  }),
}));

import {
  buildOwnerCancellationKey,
  buildOwnerCancellationMessage,
  isUrgentCancellation,
  notifyOwnerCancellation,
  type NotifyOwnerCancellationInput,
} from "./notifyOwnerCancellation";

const SHOP_ID = "10000000-0000-4000-8000-000000000001";
const APPOINTMENT_ID = "20000000-0000-4000-8000-000000000002";
const OWNER_PHONE = "5511988887777";

/** 14:00 (fuso de São Paulo) de 20/01/2027. */
const NOW = new Date("2027-01-20T17:00:00.000Z");

function input(
  overrides: Partial<NotifyOwnerCancellationInput> = {}
): NotifyOwnerCancellationInput {
  return {
    appointmentId: APPOINTMENT_ID,
    barbershopId: SHOP_ID,
    clientName: "Marina Souza",
    serviceName: "Corte",
    shopName: "Studio Bela",
    // Data distante no futuro: a guarda de "já passou" não interfere.
    appointmentDate: "2027-02-20",
    appointmentTime: "14:30",
    appointmentStatus: "CONFIRMED",
    reason: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.loggerCalls.length = 0;
  mocks.barbershopFindUnique.mockResolvedValue({ timezone: "America/Sao_Paulo" });
  mocks.notificationPreferenceFindUnique.mockResolvedValue(null);
  mocks.notificationSuppressionFindFirst.mockResolvedValue(null);
  mocks.enqueueWhatsApp.mockResolvedValue(undefined);
  mocks.getPlatformWhatsAppSettings.mockResolvedValue({
    outboundPaused: false,
    ownerBotGloballyEnabled: true,
    aiGloballyEnabled: true,
  });
  mocks.hasOwnerBotAccess.mockResolvedValue(true);
  mocks.findActiveOwnerRecipientsByShop.mockResolvedValue([
    { normalizedPhone: OWNER_PHONE, userId: "owner-1" },
  ]);
  mocks.evaluateAccess.mockResolvedValue({ allowed: true });
  mocks.getPreferences.mockResolvedValue(null);
});

describe("buildOwnerCancellationMessage", () => {
  it("monta a mensagem normal (sem motivo) em pt-BR e sem emoji de segmento", () => {
    const message = buildOwnerCancellationMessage({
      clientName: "Marina Souza",
      shopName: "Studio Bela",
      serviceName: "Corte",
      dateTimeFormatted: "20/02/2027 às 14:30",
    });

    expect(message).toContain("Cancelamento de agendamento");
    expect(message).toContain("*Marina*");
    expect(message).not.toContain("Marina Souza");
    expect(message).toContain("*Corte*");
    expect(message).toContain("*Studio Bela*");
    expect(message).toContain("20/02/2027 às 14:30");
    expect(message).not.toContain("Motivo informado pelo cliente");
    expect(message).not.toContain("menos de 24 horas");
    expect(message).not.toMatch(/[\u{1F300}-\u{1FAFF}]/u);
  });

  it("inclui o motivo informado pelo cliente (sanitizado)", () => {
    const message = buildOwnerCancellationMessage({
      clientName: "Marina Souza",
      shopName: "Studio Bela",
      serviceName: "Corte",
      dateTimeFormatted: "20/02/2027 às 14:30",
      reason: "Vou viajar https://exemplo.test/vagas",
    });

    expect(message).toContain("Motivo informado pelo cliente: Vou viajar");
    expect(message).not.toContain("https://");
  });

  it("destaca a urgência quando o cancelamento é em cima da hora (<24h)", () => {
    const message = buildOwnerCancellationMessage({
      clientName: "Marina Souza",
      shopName: "Studio Bela",
      serviceName: "Corte",
      dateTimeFormatted: "21/01/2027 às 10:00",
      urgent: true,
    });

    expect(message).toContain("*Cancelamento com menos de 24 horas");
    expect(message).toContain("vale abrir a vaga para outro cliente");
  });
});

describe("isUrgentCancellation", () => {
  it("usa o fuso do salão para decidir a janela de 24h", () => {
    // 21/01/2027 10:00 em São Paulo = 13:00Z (20h depois de NOW).
    expect(isUrgentCancellation("2027-01-21", "10:00", "America/Sao_Paulo", NOW)).toBe(true);
    // 25/01/2027 10:00 em São Paulo = 5 dias depois de NOW.
    expect(isUrgentCancellation("2027-01-25", "10:00", "America/Sao_Paulo", NOW)).toBe(false);
    // Horário já passado não é urgente (e nem chega ao aviso).
    expect(isUrgentCancellation("2027-01-19", "10:00", "America/Sao_Paulo", NOW)).toBe(false);
  });
});

describe("buildOwnerCancellationKey", () => {
  it("usa a base appt-cancel-owner:{id} com sufixo por destinatário", () => {
    const key = buildOwnerCancellationKey(APPOINTMENT_ID, "a".repeat(64));

    expect(key.startsWith(`appt-cancel-owner:${APPOINTMENT_ID}`)).toBe(true);
    expect(key).toHaveLength(`appt-cancel-owner:${APPOINTMENT_ID}:`.length + 16);
  });
});

describe("notifyOwnerCancellation", () => {
  it("avisa o dono pela instância da plataforma, com chave de idempotência", async () => {
    await notifyOwnerCancellation(input(), {
      now: () => NOW,
      evaluateAccess: mocks.evaluateAccess,
    });

    expect(mocks.enqueueWhatsApp).toHaveBeenCalledTimes(1);
    const job = mocks.enqueueWhatsApp.mock.calls[0][0];
    expect(job.phone).toBe(OWNER_PHONE);
    expect(job.platform).toBe(true);
    expect(job.instanceName).toBeUndefined();
    expect(job.notificationType).toBe("APPOINTMENT_CANCELED_OWNER");
    expect(job.deduplicationKey.startsWith(`appt-cancel-owner:${APPOINTMENT_ID}`)).toBe(true);
    expect(job.sourceType).toBe("APPOINTMENT");
    expect(job.sourceId).toBe(APPOINTMENT_ID);
  });

  it("avisa todos os números vinculados com chaves distintas", async () => {
    mocks.findActiveOwnerRecipientsByShop.mockResolvedValue([
      { normalizedPhone: OWNER_PHONE, userId: "owner-1" },
      { normalizedPhone: "5511999996666", userId: "owner-2" },
    ]);

    await notifyOwnerCancellation(input(), {
      now: () => NOW,
      evaluateAccess: mocks.evaluateAccess,
    });

    expect(mocks.enqueueWhatsApp).toHaveBeenCalledTimes(2);
    const keys = mocks.enqueueWhatsApp.mock.calls.map((call) => call[0].deduplicationKey);
    expect(new Set(keys).size).toBe(2);
  });

  it("não repete o envio do mesmo cancelamento (chamada única)", async () => {
    await notifyOwnerCancellation(input(), {
      now: () => NOW,
      evaluateAccess: mocks.evaluateAccess,
    });
    await notifyOwnerCancellation(input(), {
      now: () => NOW,
      evaluateAccess: mocks.evaluateAccess,
    });

    // A idempotência é garantida pela chave de deduplicação (mesma chave nos
    // dois disparos) — o ledger/fila descarta o segundo.
    const keys = mocks.enqueueWhatsApp.mock.calls.map((call) => call[0].deduplicationKey);
    expect(new Set(keys).size).toBe(1);
  });

  it("não envia para tenant demo", async () => {
    await notifyOwnerCancellation(input({ barbershopId: "d0000000-0000-4000-8000-000000000001" }), {
      now: () => NOW,
      evaluateAccess: mocks.evaluateAccess,
    });

    expect(mocks.enqueueWhatsApp).not.toHaveBeenCalled();
  });

  it.each(["CANCELLED", "COMPLETED", "NO_SHOW"])(
    "não avisa quando o agendamento já está %s",
    async (appointmentStatus) => {
      await notifyOwnerCancellation(input({ appointmentStatus }), {
        now: () => NOW,
        evaluateAccess: mocks.evaluateAccess,
      });

      expect(mocks.enqueueWhatsApp).not.toHaveBeenCalled();
    }
  );

  it("não avisa quando o horário do agendamento já passou no fuso do salão", async () => {
    await notifyOwnerCancellation(
      input({ appointmentDate: "2027-01-19", appointmentTime: "10:00" }),
      { now: () => NOW, evaluateAccess: mocks.evaluateAccess }
    );

    expect(mocks.enqueueWhatsApp).not.toHaveBeenCalled();
  });

  it("não avisa sem acesso de plano/assinatura do assistente", async () => {
    mocks.hasOwnerBotAccess.mockResolvedValue(false);

    await notifyOwnerCancellation(input(), {
      now: () => NOW,
      evaluateAccess: mocks.evaluateAccess,
    });

    expect(mocks.hasOwnerBotAccess).toHaveBeenCalledWith(SHOP_ID);
    expect(mocks.enqueueWhatsApp).not.toHaveBeenCalled();
  });

  it("respeita a preferência APPOINTMENT_CANCELED_OWNER desligada", async () => {
    mocks.notificationPreferenceFindUnique.mockResolvedValue({ enabled: false });

    await notifyOwnerCancellation(input(), {
      now: () => NOW,
      evaluateAccess: mocks.evaluateAccess,
    });

    expect(mocks.notificationPreferenceFindUnique).toHaveBeenCalledWith({
      where: {
        barbershopId_channel_type: {
          barbershopId: SHOP_ID,
          channel: "WHATSAPP",
          type: "APPOINTMENT_CANCELED_OWNER",
        },
      },
      select: { enabled: true },
    });
    expect(mocks.enqueueWhatsApp).not.toHaveBeenCalled();
  });

  it("a preferência do aviso ao cliente NÃO bloqueia o aviso ao dono", async () => {
    // O serviço do dono consulta só o tipo SHOP; a preferência do cliente
    // (APPOINTMENT_CANCELED) fica intacta e não interfere.
    await notifyOwnerCancellation(input(), {
      now: () => NOW,
      evaluateAccess: mocks.evaluateAccess,
    });

    const queriedType =
      mocks.notificationPreferenceFindUnique.mock.calls[0][0].where.barbershopId_channel_type.type;
    expect(queriedType).toBe("APPOINTMENT_CANCELED_OWNER");
    expect(queriedType).not.toBe("APPOINTMENT_CANCELED");
    expect(mocks.enqueueWhatsApp).toHaveBeenCalledTimes(1);
  });

  it("não avisa quando os alertas do assistente do dono estão desligados/mudos", async () => {
    mocks.getPreferences.mockResolvedValue({
      enabled: true,
      blocked: false,
      briefingEnabled: false,
      briefingTime: "07:30",
      summaryEnabled: false,
      summaryTime: "21:00",
      alertsEnabled: false,
      alertTypes: [],
      tone: "FRIENDLY",
      language: "pt-BR",
    });

    await notifyOwnerCancellation(input(), {
      now: () => NOW,
      evaluateAccess: mocks.evaluateAccess,
    });

    expect(mocks.enqueueWhatsApp).not.toHaveBeenCalled();
  });

  it("não avisa quando o tipo CANCELLATION não está nos alertTypes do dono", async () => {
    mocks.getPreferences.mockResolvedValue({
      enabled: true,
      blocked: false,
      briefingEnabled: false,
      briefingTime: "07:30",
      summaryEnabled: false,
      summaryTime: "21:00",
      alertsEnabled: true,
      alertTypes: ["CLIENT_LATE"],
      tone: "FRIENDLY",
      language: "pt-BR",
    });

    await notifyOwnerCancellation(input(), {
      now: () => NOW,
      evaluateAccess: mocks.evaluateAccess,
    });

    expect(mocks.enqueueWhatsApp).not.toHaveBeenCalled();
  });

  it("não avisa com os envios de WhatsApp pausados globalmente", async () => {
    mocks.getPlatformWhatsAppSettings.mockResolvedValue({
      outboundPaused: true,
      ownerBotGloballyEnabled: true,
      aiGloballyEnabled: true,
    });

    await notifyOwnerCancellation(input(), {
      now: () => NOW,
      evaluateAccess: mocks.evaluateAccess,
    });

    expect(mocks.enqueueWhatsApp).not.toHaveBeenCalled();
  });

  it("não avisa com o assistente do dono globalmente desligado", async () => {
    mocks.getPlatformWhatsAppSettings.mockResolvedValue({
      outboundPaused: false,
      ownerBotGloballyEnabled: false,
      aiGloballyEnabled: true,
    });

    await notifyOwnerCancellation(input(), {
      now: () => NOW,
      evaluateAccess: mocks.evaluateAccess,
    });

    expect(mocks.enqueueWhatsApp).not.toHaveBeenCalled();
  });

  it("não avisa quando não há número do dono vinculado (só log)", async () => {
    mocks.findActiveOwnerRecipientsByShop.mockResolvedValue([]);

    await notifyOwnerCancellation(input(), {
      now: () => NOW,
      evaluateAccess: mocks.evaluateAccess,
    });

    expect(mocks.enqueueWhatsApp).not.toHaveBeenCalled();
    const logs = mocks.loggerCalls.filter((entry) => entry.obj.reason === "NO_OWNER_PHONE");
    expect(logs.length).toBe(1);
  });

  it("não avisa owner com CPF bloqueado", async () => {
    mocks.evaluateAccess.mockResolvedValue({
      allowed: false,
      code: "CPF_BLOCKED",
      statusCode: 403,
      message: "detalhe interno",
      safeMessage: "Seu CPF está bloqueado.",
    });

    await notifyOwnerCancellation(input(), {
      now: () => NOW,
      evaluateAccess: mocks.evaluateAccess,
    });

    expect(mocks.enqueueWhatsApp).not.toHaveBeenCalled();
    expect(mocks.evaluateAccess).toHaveBeenCalledWith(
      expect.objectContaining({
        barbershopId: SHOP_ID,
        userId: "owner-1",
        role: "OWNER",
        requirements: ["SUBSCRIPTION"],
      })
    );
  });

  it("entrega somente aos owners elegíveis do salão", async () => {
    const eligiblePhone = "5511999996666";
    mocks.findActiveOwnerRecipientsByShop.mockResolvedValue([
      { normalizedPhone: OWNER_PHONE, userId: "owner-blocked" },
      { normalizedPhone: eligiblePhone, userId: "owner-allowed" },
    ]);
    mocks.evaluateAccess.mockImplementation(async ({ userId }: { userId?: string | null }) =>
      userId === "owner-allowed"
        ? { allowed: true }
        : {
            allowed: false,
            code: "CPF_BLOCKED",
            statusCode: 403,
            message: "detalhe interno",
            safeMessage: "Seu CPF está bloqueado.",
          }
    );

    await notifyOwnerCancellation(input(), {
      now: () => NOW,
      evaluateAccess: mocks.evaluateAccess,
    });

    expect(mocks.enqueueWhatsApp).toHaveBeenCalledTimes(1);
    expect(mocks.enqueueWhatsApp.mock.calls[0][0].phone).toBe(eligiblePhone);
    expect(mocks.enqueueWhatsApp.mock.calls[0][0].barbershopId).toBe(SHOP_ID);
  });

  it("respeita o opt-out do número do dono", async () => {
    mocks.notificationSuppressionFindFirst.mockResolvedValue({ id: "sup-1" });

    await notifyOwnerCancellation(input(), {
      now: () => NOW,
      evaluateAccess: mocks.evaluateAccess,
    });

    expect(mocks.enqueueWhatsApp).not.toHaveBeenCalled();
  });

  it("ignora número do dono inválido", async () => {
    mocks.findActiveOwnerRecipientsByShop.mockResolvedValue([
      { normalizedPhone: "123", userId: "owner-invalid" },
    ]);

    await notifyOwnerCancellation(input(), {
      now: () => NOW,
      evaluateAccess: mocks.evaluateAccess,
    });

    expect(mocks.enqueueWhatsApp).not.toHaveBeenCalled();
  });

  it("nunca propaga falha do envio (fire-and-forget seguro)", async () => {
    mocks.enqueueWhatsApp.mockRejectedValue(new Error("fila fora do ar"));

    await expect(
      notifyOwnerCancellation(input(), { now: () => NOW, evaluateAccess: mocks.evaluateAccess })
    ).resolves.toBeUndefined();
  });

  it("nunca propaga falha na preparação (ex.: banco fora)", async () => {
    mocks.findActiveOwnerRecipientsByShop.mockRejectedValue(new Error("banco fora"));

    await expect(
      notifyOwnerCancellation(input(), { now: () => NOW, evaluateAccess: mocks.evaluateAccess })
    ).resolves.toBeUndefined();
  });

  it("mascara o telefone do dono nos logs", async () => {
    await notifyOwnerCancellation(input(), {
      now: () => NOW,
      evaluateAccess: mocks.evaluateAccess,
    });

    const serialized = JSON.stringify(mocks.loggerCalls);
    expect(serialized).not.toContain(OWNER_PHONE);
    expect(serialized).toContain("7777");
  });

  it("marca a urgência quando o cancelamento é em cima da hora", async () => {
    await notifyOwnerCancellation(
      input({ appointmentDate: "2027-01-21", appointmentTime: "10:00" }),
      { now: () => NOW, evaluateAccess: mocks.evaluateAccess }
    );

    const job = mocks.enqueueWhatsApp.mock.calls[0][0];
    expect(job.message).toContain("menos de 24 horas");
  });
});

describe("mensagens de exemplo geradas pela função real", () => {
  it("gera os payloads sem enviar para número real", async () => {
    const base = {
      clientName: "Marina Souza",
      shopName: "Studio Bela",
      serviceName: "Corte",
      dateTimeFormatted: "20/02/2027 às 14:30",
    };
    const normal = buildOwnerCancellationMessage(base);
    const withReason = buildOwnerCancellationMessage({
      ...base,
      reason: "Precisamos ajustar a agenda neste dia.",
    });
    const urgent = buildOwnerCancellationMessage({
      ...base,
      dateTimeFormatted: "21/01/2027 às 10:00",
      urgent: true,
    });
    const urgentWithReason = buildOwnerCancellationMessage({
      ...base,
      dateTimeFormatted: "21/01/2027 às 10:00",
      reason: "Precisamos ajustar a agenda neste dia.",
      urgent: true,
    });

    expect(normal).not.toContain("Motivo informado pelo cliente");
    expect(withReason).toContain("Motivo informado pelo cliente:");
    expect(urgent).toContain("menos de 24 horas");
    expect(urgentWithReason).toContain("menos de 24 horas");

    console.log(
      [
        "",
        "[OWNER_CANCELLATION_MESSAGES_REAL]",
        "--- normal / sem motivo ---",
        normal,
        "--- normal / com motivo ---",
        withReason,
        "--- urgente / sem motivo ---",
        urgent,
        "--- urgente / com motivo ---",
        urgentWithReason,
        "[END_OWNER_CANCELLATION_MESSAGES_REAL]",
        "",
      ].join("\n")
    );
  });
});
