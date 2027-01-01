import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  send: vi.fn(async (_phone: string, _text: string) => true),
  links: vi.fn(),
  already: vi.fn(),
  create: vi.fn(),
  appointments: vi.fn(),
}));

vi.mock("@/libs/prismaClient", () => ({
  prisma: {
    ownerBotLink: { findMany: mocks.links },
    ownerBotActionLog: { findFirst: mocks.already, create: mocks.create },
    appointment: { findMany: mocks.appointments },
  },
}));
vi.mock("@/shared/services/platformWhatsAppSettings", () => ({
  getPlatformWhatsAppSettings: vi.fn(async () => ({
    ownerBotGloballyEnabled: true,
    outboundPaused: false,
  })),
}));
vi.mock("@/shared/services/barbershopAccessPolicy", () => ({
  evaluateBarbershopAccess: vi.fn(async () => ({ allowed: true })),
}));
vi.mock("@/modules/appointments/services/notifyClientCancellation", () => ({
  isDemoTenant: () => false,
}));
vi.mock("./ownerBotMessenger", () => ({
  EvolutionOwnerBotMessenger: class {
    send = mocks.send;
  },
}));

import { buildWeeklyAgenda, runWeeklyAgendas } from "./weeklyAgenda";

// 04/01/2027 é segunda-feira; 11:00 UTC são 08:00 em São Paulo.
const MONDAY = new Date("2027-01-04T11:00:00Z");

describe("agenda da semana", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.already.mockResolvedValue(null);
    mocks.links.mockResolvedValue([
      {
        barbershopId: "shop-1",
        userId: "user-1",
        normalizedPhone: "5511999999999",
        barbershop: { timezone: "America/Sao_Paulo", OwnerBotPreference: null },
      },
    ]);
    mocks.appointments.mockResolvedValue([
      {
        date: new Date("2027-01-04T00:00:00Z"),
        time: "09:00",
        customerName: "Ana",
        service: { name: "Corte" },
        staff: null,
      },
    ]);
  });

  it("envia na segunda, com os sete dias, e registra o envio", async () => {
    expect(await runWeeklyAgendas(MONDAY)).toBe(1);

    const text = mocks.send.mock.calls[0][1];
    expect(text).toContain("Segunda, 04/01");
    expect(text).toContain("09:00 — Ana (Corte)");
    expect(text).toContain("Domingo, 10/01");
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["terça", new Date("2027-01-05T11:00:00Z")],
    ["segunda antes das 7h", new Date("2027-01-04T09:00:00Z")],
  ])("não envia na %s", async (_name, now) => {
    expect(await runWeeklyAgendas(now)).toBe(0);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("não repete na mesma segunda", async () => {
    mocks.already.mockResolvedValue({ id: "log-1" });
    expect(await runWeeklyAgendas(MONDAY)).toBe(0);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("divide agendas grandes sem perder horários", () => {
    const items = Array.from({ length: 300 }, (_, i) => ({
      day: "2027-01-04",
      time: "09:00",
      customerName: `Cliente ${i}`,
    }));
    const messages = buildWeeklyAgenda("2027-01-04", items);
    expect(messages.length).toBeGreaterThan(1);
    expect(messages.join("\n").match(/• /g)).toHaveLength(300);
  });
});
