/// <reference types="vitest/globals" />

const mocks = vi.hoisted(() => ({
  barbershopFindUnique: vi.fn(),
  notificationPreferenceFindUnique: vi.fn(),
  notificationSuppressionFindFirst: vi.fn(),
  enqueueWhatsApp: vi.fn(),
  getPlatformWhatsAppSettings: vi.fn(),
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

import {
  buildClientCancellationMessage,
  buildPublicBookingUrl,
  firstNameOf,
  formatAppointmentDateTime,
  isAppointmentInPast,
  isDemoTenant,
  notifyClientCancellation,
  sanitizeCancellationReason,
  type NotifyClientCancellationInput,
} from "./notifyClientCancellation";
import { getNotificationV2Mode } from "@/modules/notifications/services/notificationDeliveryService";

const SHOP_ID = "10000000-0000-4000-8000-000000000001";
const APPOINTMENT_ID = "20000000-0000-4000-8000-000000000002";
const PUBLIC_URL = `https://app.agendaja.com.br/queue/${SHOP_ID}?tab=appointments`;

const SHOP_ROW = {
  name: "Studio Bela",
  active: true,
  createdAt: new Date(),
  timezone: "America/Sao_Paulo",
  evolutionInstanceName: "studio-bela",
  subscriptions: [],
};

function input(
  overrides: Partial<NotifyClientCancellationInput> = {},
): NotifyClientCancellationInput {
  return {
    appointmentId: APPOINTMENT_ID,
    barbershopId: SHOP_ID,
    clientId: null,
    clientName: "Marina Souza",
    clientPhone: "(11) 98888-7777",
    shopName: "Studio Bela",
    serviceName: "Corte",
    // Data distante no futuro: o guard de "já passou" não interfere no teste.
    appointmentDate: new Date("2099-01-20T00:00:00.000Z"),
    appointmentTime: "14:30",
    appointmentStatus: "CONFIRMED",
    reason: null,
    publicBookingUrl: PUBLIC_URL,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NOTIFICATION_V2_MODE", "disabled");
  mocks.barbershopFindUnique.mockResolvedValue(SHOP_ROW);
  mocks.notificationPreferenceFindUnique.mockResolvedValue(null);
  mocks.notificationSuppressionFindFirst.mockResolvedValue(null);
  mocks.enqueueWhatsApp.mockResolvedValue(undefined);
  mocks.getPlatformWhatsAppSettings.mockResolvedValue({
    outboundPaused: false,
    aiGloballyEnabled: true,
    ownerBotGloballyEnabled: true,
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("buildClientCancellationMessage", () => {
  it("constrói a mensagem sem motivo e sem link", () => {
    const message = buildClientCancellationMessage({
      clientName: "Marina Souza",
      shopName: "Studio Bela",
      serviceName: "Corte",
      dateTimeFormatted: "20/01/2027 às 14:30",
    });

    expect(message).toContain("Olá, Marina!");
    expect(message).not.toContain("Marina Souza");
    expect(message).toContain("*Studio Bela* (Corte)");
    expect(message).toContain("20/01/2027 às 14:30");
    expect(message).not.toContain("Motivo:");
    expect(message).not.toContain("remarcar");
    expect(message).not.toContain("💈");
  });

  it("usa apenas o primeiro nome do cliente na saudação", () => {
    expect(firstNameOf("  Marina   Souza  ")).toBe("Marina");
    expect(firstNameOf("Marina")).toBe("Marina");
    expect(firstNameOf("   ")).toBe("");

    const message = buildClientCancellationMessage({
      clientName: "Marina Souza Oliveira",
      shopName: "Studio Bela",
      serviceName: "Corte",
      dateTimeFormatted: "20/01/2027 às 14:30",
    });
    expect(message).toContain("Olá, Marina!");
  });

  it("constrói a mensagem com motivo e com link", () => {
    const message = buildClientCancellationMessage({
      clientName: "Marina Souza",
      shopName: "Studio Bela",
      serviceName: "Corte",
      dateTimeFormatted: "20/01/2027 às 14:30",
      reason: "Manutenção da própria agenda",
      publicBookingUrl: PUBLIC_URL,
    });

    expect(message).toContain("Motivo: Manutenção da própria agenda");
    expect(message).toContain(`Você pode remarcar quando quiser: ${PUBLIC_URL}`);
  });
});

describe("sanitizeCancellationReason", () => {
  it("remove quebra de linha e URL", () => {
    const sanitized = sanitizeCancellationReason(
      "Primeira linha\nsegunda linha https://exemplo.test/agendar",
    );

    expect(sanitized).toBe("Primeira linha segunda linha");
    expect(sanitized).not.toContain("\n");
    expect(sanitized).not.toContain("https://");
  });

  it("limita o motivo a 300 caracteres", () => {
    const sanitized = sanitizeCancellationReason("x".repeat(350));

    expect(sanitized).toHaveLength(300);
    expect(sanitized.endsWith("...")).toBe(true);
  });
});

describe("formatAppointmentDateTime", () => {
  it("usa diretamente o dia civil e a hora do salão", () => {
    const fromYmd = formatAppointmentDateTime("2027-01-20", "14:30");
    const fromDate = formatAppointmentDateTime(
      new Date("2027-01-20T00:00:00.000Z"),
      "14:30",
    );

    expect(fromYmd).toBe("20/01/2027 às 14:30");
    expect(fromDate).toBe("20/01/2027 às 14:30");
    console.log(
      `[TIMEZONE_RESULT] TZ=${process.env.TZ ?? "(unset)"} ymd=${fromYmd} date=${fromDate}`,
    );
  });
});

describe("isAppointmentInPast", () => {
  it("compara o horário no fuso do salão, não no fuso do servidor", () => {
    // 14:30 em São Paulo = 17:30Z.
    const before = isAppointmentInPast(
      "2027-01-20",
      "14:30",
      "America/Sao_Paulo",
      new Date("2027-01-20T17:00:00.000Z"),
    );
    const after = isAppointmentInPast(
      "2027-01-20",
      "14:30",
      "America/Sao_Paulo",
      new Date("2027-01-20T18:00:00.000Z"),
    );

    expect(before).toBe(false);
    expect(after).toBe(true);
  });

  it("não bloqueia o aviso quando data/hora são inválidas", () => {
    expect(isAppointmentInPast("", "", "America/Sao_Paulo")).toBe(false);
    expect(isAppointmentInPast("2027-01-20", "99:99", "America/Sao_Paulo")).toBe(false);
  });
});

describe("notifyClientCancellation", () => {
  it.each([
    "d0000000-0000-4000-8000-000000000001",
    "d0000000-1111-4222-8333-444444444444",
    "d1a0b0c2-1111-4222-8333-444444444444",
  ])("não envia para tenant demo %s", async (barbershopId) => {
    expect(isDemoTenant(barbershopId)).toBe(true);

    await notifyClientCancellation(input({ barbershopId }));

    expect(mocks.enqueueWhatsApp).not.toHaveBeenCalled();
  });

  it("não envia com telefone inválido", async () => {
    await notifyClientCancellation(input({ clientPhone: "123" }));

    expect(mocks.enqueueWhatsApp).not.toHaveBeenCalled();
  });

  it.each(["CANCELLED", "COMPLETED", "NO_SHOW"])(
    "não avisa quando o agendamento já está %s",
    async (appointmentStatus) => {
      await notifyClientCancellation(input({ appointmentStatus }));

      expect(mocks.enqueueWhatsApp).not.toHaveBeenCalled();
    },
  );

  it("não avisa quando o horário do agendamento já passou no fuso do salão", async () => {
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);

    await notifyClientCancellation(
      input({ appointmentDate: `${yesterday}T00:00:00.000Z`, appointmentTime: "10:00" }),
    );

    expect(mocks.enqueueWhatsApp).not.toHaveBeenCalled();
  });

  it("respeita a preferência APPOINTMENT_CANCELED desligada no modo disabled", async () => {
    expect(getNotificationV2Mode()).toBe("disabled");
    mocks.notificationPreferenceFindUnique.mockResolvedValue({ enabled: false });

    await notifyClientCancellation(input());

    expect(mocks.notificationPreferenceFindUnique).toHaveBeenCalledWith({
      where: {
        barbershopId_channel_type: {
          barbershopId: SHOP_ID,
          channel: "WHATSAPP",
          type: "APPOINTMENT_CANCELED",
        },
      },
      select: { enabled: true },
    });
    expect(mocks.enqueueWhatsApp).not.toHaveBeenCalled();
  });

  it("a preferência do aviso ao dono NÃO bloqueia o aviso ao cliente", async () => {
    // O serviço do cliente consulta só o tipo CLIENT; desligar o aviso ao
    // dono (APPOINTMENT_CANCELED_OWNER) não afeta o aviso ao cliente.
    await notifyClientCancellation(input());

    const queriedType =
      mocks.notificationPreferenceFindUnique.mock.calls[0][0].where
        .barbershopId_channel_type.type;
    expect(queriedType).toBe("APPOINTMENT_CANCELED");
    expect(queriedType).not.toBe("APPOINTMENT_CANCELED_OWNER");
    expect(mocks.enqueueWhatsApp).toHaveBeenCalledTimes(1);
  });

  it("respeita o opt-out do cliente no modo disabled", async () => {
    expect(getNotificationV2Mode()).toBe("disabled");
    mocks.notificationSuppressionFindFirst.mockResolvedValue({ id: "sup-1" });

    await notifyClientCancellation(input());

    expect(mocks.notificationSuppressionFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          scopeKey: { in: ["global", SHOP_ID] },
          channel: "WHATSAPP",
          active: true,
        }),
      }),
    );
    expect(mocks.enqueueWhatsApp).not.toHaveBeenCalled();
  });

  it("não envia sem acesso de plano/assinatura do WhatsApp", async () => {
    mocks.barbershopFindUnique.mockResolvedValue({
      ...SHOP_ROW,
      createdAt: new Date("2020-01-01T00:00:00.000Z"),
      subscriptions: [],
    });

    await notifyClientCancellation(input());

    expect(mocks.enqueueWhatsApp).not.toHaveBeenCalled();
  });

  it("usa o nome do banco quando o nome recebido vem vazio e normaliza o telefone", async () => {
    await notifyClientCancellation(input({ shopName: "   " }));

    expect(mocks.enqueueWhatsApp).toHaveBeenCalledTimes(1);
    const job = mocks.enqueueWhatsApp.mock.calls[0][0];
    expect(job.phone).toBe("5511988887777");
    expect(job.message).toContain("*Studio Bela*");
  });
});

describe("buildPublicBookingUrl", () => {
  it("monta o mesmo destino público de agendamento usado pelo app", () => {
    vi.stubEnv("FRONTEND_URL", "https://app.agendaja.com.br/");

    expect(buildPublicBookingUrl(SHOP_ID)).toBe(PUBLIC_URL);
  });
});

describe("mensagens de exemplo geradas pela função real", () => {
  it("gera mensagens para um agendamento fictício futuro", () => {
    vi.stubEnv("FRONTEND_URL", "https://app.agendaja.com.br/");
    const future = new Date(Date.now() + 45 * 24 * 60 * 60 * 1000);
    const appointmentDate = future.toISOString().slice(0, 10);
    const appointmentTime = "14:30";
    const dateTimeFormatted = formatAppointmentDateTime(
      appointmentDate,
      appointmentTime,
    );
    const base = {
      clientName: "Marina Souza",
      shopName: "Studio Bela",
      serviceName: "Corte",
      dateTimeFormatted,
    };
    const withoutReason = buildClientCancellationMessage(base);
    const withReason = buildClientCancellationMessage({
      ...base,
      reason: "Precisamos ajustar a agenda neste dia.",
    });
    const withLink = buildClientCancellationMessage({
      ...base,
      publicBookingUrl: buildPublicBookingUrl(SHOP_ID),
    });
    const withReasonAndLink = buildClientCancellationMessage({
      ...base,
      reason: "Precisamos ajustar a agenda neste dia.",
      publicBookingUrl: buildPublicBookingUrl(SHOP_ID),
    });

    expect(new Date(`${appointmentDate}T${appointmentTime}:00Z`).getTime()).toBeGreaterThan(
      Date.now(),
    );
    console.log(
      [
        "",
        "[CANCELMENT_MESSAGES_REAL]",
        `appointmentDate=${appointmentDate} appointmentTime=${appointmentTime}`,
        "--- sem motivo / sem link ---",
        withoutReason,
        "--- com motivo / sem link ---",
        withReason,
        "--- sem motivo / com link ---",
        withLink,
        "--- com motivo / com link ---",
        withReasonAndLink,
        "[END_CANCELMENT_MESSAGES_REAL]",
        "",
      ].join("\n"),
    );
  });
});
