/// <reference types="vitest/globals" />
const db = vi.hoisted(() => ({ findUnique: vi.fn(), findMany: vi.fn(), update: vi.fn(), enqueue: vi.fn() }));

vi.mock("@/libs/prismaClient", () => ({
  prisma: { appointment: { findUnique: db.findUnique, findMany: db.findMany, update: db.update } },
}));
vi.mock("@/shared/infra/queue", () => ({ enqueueWhatsApp: db.enqueue }));
vi.mock("@/shared/services/platformWhatsAppSettings", () => ({
  getPlatformWhatsAppSettings: vi.fn().mockResolvedValue({ outboundPaused: false }),
}));
vi.mock("@/shared/utils/subscriptionAccess", () => ({
  subscriptionGrantsAccess: () => ({ allowed: true }),
}));

import { clientNoticeKey, clientNoticeMark } from "./clientNotice";
import { notifyClientSchedule, retryPendingClientNotices } from "./notifyClientSchedule";

const requestedAt = new Date("2026-12-22T10:00:00.000Z");
const appointment = (overrides: Record<string, unknown> = {}) => ({
  barbershopId: "shop-1",
  clientId: null,
  customerName: "Ana",
  whatsapp: "11987654321",
  date: new Date("2099-01-10T00:00:00.000Z"),
  time: "14:00",
  status: "CONFIRMED",
  source: "PUBLIC",
  clientNoticeKind: "confirmation",
  clientNoticeRequestedAt: requestedAt,
  service: { name: "Corte" },
  barbershop: {
    name: "Studio",
    active: true,
    createdAt: new Date(),
    timezone: "America/Sao_Paulo",
    evolutionInstanceName: "studio",
    subscriptions: [],
  },
  ...overrides,
});

describe("aviso pendente ao cliente", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.findUnique.mockResolvedValue(appointment());
    db.findMany.mockResolvedValue([{ id: "a1" }]);
    db.update.mockResolvedValue({});
    db.enqueue.mockResolvedValue(undefined);
  });

  it("grava a pendência antes de tentar enviar", async () => {
    db.enqueue.mockRejectedValue(new Error("redis fora"));
    await notifyClientSchedule("a1", "confirmation");
    expect(db.update).toHaveBeenCalledWith({
      where: { id: "a1" },
      data: { clientNoticeKind: "confirmation", clientNoticeRequestedAt: expect.any(Date) },
    });
    expect(db.update).toHaveBeenCalledBefore(db.enqueue);
  });

  it("reenvia o pendente com a mesma chave", async () => {
    await retryPendingClientNotices();
    await retryPendingClientNotices();
    const keys = db.enqueue.mock.calls.map(([job]) => job.deduplicationKey);
    expect(keys).toEqual([
      clientNoticeKey("a1", "confirmation", requestedAt),
      clientNoticeKey("a1", "confirmation", requestedAt),
    ]);
  });

  it("envia o endereço com o link do mapa, menos no atendimento remoto", async () => {
    const base = appointment().barbershop;
    const barbershop = { ...base, address: "Rua A, 10", city: "São Paulo" };
    db.findUnique.mockResolvedValue(appointment({ barbershop }));
    await retryPendingClientNotices();
    db.findUnique.mockResolvedValue(appointment({ barbershop, modality: "VIDEO" }));
    await retryPendingClientNotices();
    const [presential, remote] = db.enqueue.mock.calls.map(([job]) => job.message);
    expect(presential).toContain("📍 Endereço: Rua A, 10, São Paulo");
    expect(presential).toContain("https://www.google.com/maps/search/?api=1&query=Rua%20A");
    expect(remote).not.toContain("Endereço");
  });

  it("envia o profissional e o link só para quem marcou pelo site", async () => {
    const staff = { name: "João Silva" };
    db.findUnique.mockResolvedValue(appointment({ staff }));
    await retryPendingClientNotices();
    db.findUnique.mockResolvedValue(appointment({ staff, source: "APP" }));
    await retryPendingClientNotices();
    const [site, panel] = db.enqueue.mock.calls.map(([job]) => job.message);
    expect(site).toContain("(Corte com João)");
    expect(site).toContain("/agendamento/gerenciar?token=");
    expect(panel).not.toContain("/agendamento/gerenciar");
  });

  it("descarta o aviso de horário que já passou", async () => {
    db.findUnique.mockResolvedValue(appointment({ date: new Date("2020-01-10T00:00:00.000Z") }));
    await retryPendingClientNotices();
    expect(db.enqueue).not.toHaveBeenCalled();
    expect(db.update).toHaveBeenCalledWith({
      where: { id: "a1" },
      data: { clientNoticeKind: null, clientNoticeRequestedAt: null },
    });
  });

  it("o envio confirmado só limpa o pedido correspondente", () => {
    const mark = clientNoticeMark("a1", clientNoticeKey("a1", "rescheduled", requestedAt));
    expect(mark?.where).toEqual({ id: "a1", clientNoticeRequestedAt: requestedAt });
    expect(clientNoticeMark("a1", "reminder:a1")).toBeNull();
  });
});
