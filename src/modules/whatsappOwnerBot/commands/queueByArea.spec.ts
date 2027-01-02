import { describe, expect, it, vi } from "vitest";
import { closeDayCommands } from "./closeDayCommands";
import { agendaCommands } from "./agendaCommands";

const person = (id: string, customerName: string, serviceArea: string) => ({
  id,
  customerName,
  serviceArea,
  serviceName: "Serviço",
  status: "WAITING",
});
const queue = [person("1", "Ana", "NAILS"), person("2", "Bia", "HAIR")];

const context = (raw: string) =>
  ({
    raw,
    segment: "NAIL_STUDIO",
    labels: { queue: "fila", service: "serviço" },
    actor: { barbershopId: "loja" },
    now: new Date("2026-10-27T12:00:00Z"),
    timezone: "America/Sao_Paulo",
    confirmed: false,
    actions: {
      openDay: vi.fn(async () => ({ queue, appointments: [], billedAppointmentIds: [] })),
      listWaitingQueue: async () => queue,
      queueMetrics: async () => ({}),
      listServices: async () => [{ area: "NAILS" }, { area: "HAIR" }],
      queueWait: async () => (area: string | null) => (area === "HAIR" ? 25 : 40),
    },
  }) as never;

const run = (id: string, raw: string) =>
  [...closeDayCommands, ...agendaCommands].find((c) => c.id === id)!.run(context(raw), { raw } as never);

describe("fila por modalidade no robô do gestor", () => {
  it("chama o próximo da fila pedida", async () => {
    const result = await run("queue.callNext", "chamar o proximo de cabelo");
    expect(result.confirmation?.summary).toContain("Bia");
  });

  it("sem dizer a fila, pergunta qual", async () => {
    const result = await run("queue.callNext", "chamar proximo");
    expect(result.confirmation).toBeUndefined();
    expect(result.text).toContain("chamar próximo de manicure");
  });

  it("status separa as filas e mostra a espera de cada uma", async () => {
    const { text, list } = await run("queue.status", "fila");
    expect(text).toMatch(/Cabelo\*: 1 esperando\. Quem chegar agora espera cerca de 25 min/);
    expect(text).toMatch(/Manicure e pedicure\*: 1 esperando\. Quem chegar agora espera cerca de 40 min/);
    expect(list?.items.map((item) => item.id)).toEqual(["2", "1"]);
  });
});
