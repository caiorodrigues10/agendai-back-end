import { describe, expect, it, vi } from "vitest";
import { agendaCommands } from "./agendaCommands";

const command = (id: string) => agendaCommands.find((item) => item.id === id)!;

function context(slots: string[]) {
  return {
    actor: { barbershopId: "shop-1" },
    timezone: "America/Sao_Paulo",
    now: new Date("2026-12-23T04:22:00Z"), // 01:22 em São Paulo
    periods: {},
    labels: { appointment: "agenda", service: "serviço", servicePlural: "serviços" },
    actions: {
      listAppointments: vi.fn(async () => []),
      listAppointmentsRange: vi.fn(async () => []),
      listServices: vi.fn(async () => [
        { id: "longo", avgTimeMinutes: 60 },
        { id: "curto", avgTimeMinutes: 30 },
      ]),
      availableSlots: vi.fn(async () => slots.map((time) => ({ time }))),
    },
  } as any;
}

describe("agenda do dono no WhatsApp", () => {
  it("sem clientes, mostra os horários livres de hoje", async () => {
    const ctx = context(["09:00", "09:30"]);
    const out = await command("agenda.today").run(ctx, { raw: "agenda" } as any);
    expect(out.text).toContain("09:00, 09:30");
    expect(ctx.actions.availableSlots).toHaveBeenCalledWith("shop-1", "curto", "2026-12-23");
  });

  it("sem ninguém hoje, mostra os próximos marcados", async () => {
    const ctx = context(["09:00"]);
    ctx.actions.listAppointmentsRange.mockResolvedValue([
      {
        date: new Date("2026-12-29T00:00:00Z"),
        time: "09:30",
        customerName: "Larissa",
        serviceName: "Corte + barba",
        status: "SCHEDULED",
      },
    ]);
    const out = await command("agenda.today").run(ctx, { raw: "agenda" } as any);
    expect(out.text).toContain("29/12 09:30 — Larissa (Corte + barba)");
  });

  it.each(["e para o dia 24", "agenda dia 24", "e 24/12"])("responde o dia pedido: %s", async (raw) => {
    const ctx = context(["09:00"]);
    const out = await command("agenda.today").run(ctx, { raw } as any);
    expect(ctx.actions.listAppointments).toHaveBeenCalledWith("shop-1", "2026-12-24");
    expect(out.text).toContain("Ninguém marcado para 24/12");
    expect(out.text).toContain("Horários livres 24/12");
  });

  it("horários livres de amanhã consulta amanhã", async () => {
    const ctx = context(["10:00"]);
    const period = { kind: "day", label: "amanhã", from: new Date("2026-12-24T03:00:00Z") };
    await command("agenda.free").run(ctx, { period, raw: "horarios livres amanha" } as any);
    expect(ctx.actions.availableSlots).toHaveBeenCalledWith("shop-1", "curto", "2026-12-24");
  });
});

describe("agenda do dono com modalidades", () => {
  it("separa os horários livres e atende o pedido de uma só", async () => {
    const ctx = context(["09:00"]);
    ctx.actions.listServices.mockResolvedValue([
      { id: "corte", avgTimeMinutes: 30, area: "HAIR" },
      { id: "fio", avgTimeMinutes: 60, area: "LASH" },
    ]);
    ctx.periods = { day: { from: ctx.now, label: "hoje" } };
    const all = await command("agenda.free").run(ctx, { raw: "horários livres" } as any);
    expect(all.text).toContain("*Cabelo*");
    expect(all.text).toContain("*Cílios e sobrancelha*");
    const lash = await command("agenda.free").run(ctx, { raw: "horários livres de cílios" } as any);
    expect(lash.text).not.toContain("*Cabelo*");
  });
});

describe("agenda por modalidade", () => {
  const items = [
    { date: new Date("2026-12-23T00:00:00Z"), time: "09:00", customerName: "Bia", serviceId: "corte", staffId: "s1", status: "SCHEDULED" },
    { date: new Date("2026-12-23T00:00:00Z"), time: "10:00", customerName: "Lia", serviceId: "cilios", staffId: "s1", status: "SCHEDULED" },
  ];
  const areaContext = () => {
    const ctx = context([]);
    ctx.actions.listServices.mockResolvedValue([
      { id: "corte", area: "HAIR" },
      { id: "cilios", area: "LASH" },
    ]);
    ctx.actions.listAppointments.mockResolvedValue(items);
    ctx.actions.listAppointmentsRange.mockResolvedValue(items);
    ctx.actions.listStaff = vi.fn(async () => [{ id: "s1", name: "Ana" }]);
    return ctx;
  };

  it("separa a agenda da semana", async () => {
    const period = { kind: "week", label: "semana", from: new Date("2026-12-23T03:00:00Z"), to: new Date("2026-12-29T03:00:00Z") };
    const out = await command("agenda.week").run(areaContext(), { period, raw: "agenda da semana" } as any);
    expect(out.text).toContain("*Cabelo*\n• 09:00 Bia");
    expect(out.text).toContain("*Cílios e sobrancelha*\n• 10:00 Lia");
  });

  it("separa a agenda de um profissional", async () => {
    const out = await command("agenda.staff").run(areaContext(), { staffName: "Ana", raw: "agenda da Ana" } as any);
    expect(out.text).toContain("*Cabelo*\n1. 09:00");
    expect(out.text).toContain("*Cílios e sobrancelha*\n2. 10:00");
  });
});
