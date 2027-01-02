import { describe, expect, it, vi } from "vitest";
import { AppError } from "@/shared/errors/AppError";
import { OwnerBotService } from "./ownerBotService";
import { InMemoryOwnerBotStore } from "./ownerBotStore";

const PHONE = "551199999999";

function setup(slots: string[] | null = null, addons: unknown[] = []) {
  const sent: string[] = [];
  const createAppointment = vi.fn(async (input: Record<string, string>) => ({
    ...input,
    serviceName: "Corte",
  }));
  const checkSlot = vi.fn(async (_shop: string, _service: string, _date: string, time: string) => {
    if (time === "03:00") throw new AppError("Horário fora da agenda do estabelecimento", 400);
    if (time === "10:00") throw new AppError("Horário indisponível (todos os profissionais ocupados)", 409);
  });
  const rescheduleAppointment = vi.fn(async (..._args: unknown[]) => ({}));
  const joinQueue = vi.fn(async (..._args: unknown[]) => ({}));
  const link = {
    id: "link-1",
    userId: "user-1",
    barbershopId: "shop-1",
    normalizedPhone: PHONE,
    linkedAt: new Date(),
    user: { id: "user-1", name: "Dona Marina", role: "OWNER", active: true },
    barbershop: {
      id: "shop-1",
      name: "Studio Marina",
      businessSegment: "HAIR_SALON",
      whatsapp: PHONE,
      active: true,
    },
  };
  const service = new OwnerBotService({
    repo: {
      findActiveLinksByPhone: async () => [link],
      logAction: async () => "log-1",
      touchLink: async () => undefined,
      getPreferences: async () => null,
      findActiveLinksByUser: async () => [link],
    } as never,
    store: new InMemoryOwnerBotStore(),
    messenger: { send: async (_to: string, text: string) => (sent.push(text), true) },
    actions: {
      listServices: async () => [{ id: "service-1", name: "Corte" }],
      shopTimezone: async () => "America/Sao_Paulo",
      checkSlot,
      listAddons: async () => addons,
      ...(slots && { availableSlots: async () => slots.map((time) => ({ time })) }),
      createAppointment,
      joinQueue,
      rescheduleAppointment,
      listAppointments: async () => [
        {
          id: "appt-1",
          serviceId: "service-1",
          staffId: "staff-1",
          time: "15:00",
          status: "CONFIRMED",
          customerName: "Joana",
          serviceName: "Corte",
        },
      ],
    } as never,
    hasAccess: async () => true,
    now: () => new Date("2026-10-27T12:00:00Z"),
    isPaused: async () => false,
  });
  let id = 0;
  const say = async (text: string, mentionedPhone?: string) => {
    await service.handleIncoming({ messageId: `m${++id}`, phone: PHONE, text, mentionedPhone });
    return sent[sent.length - 1];
  };
  return { say, createAppointment, checkSlot, rescheduleAppointment, joinQueue };
}

describe("conversa de agendamento, do Agendar à confirmação", () => {
  it("barra horário ruim e comando no lugar do nome, e agenda no fim", async () => {
    const { say, createAppointment } = setup();

    expect(await say("Agendar")).toContain("1. Corte");
    expect(await say("Corte")).toContain("Para que dia?");
    expect(await say("amanhã")).toContain("Que horas?");
    expect(await say("03:00")).toContain("fora da agenda");
    expect(await say("10:00")).toContain("ocupados");
    expect(await say("17:30")).toContain("nome do cliente");
    for (const notAName of ["menu", "ajuda", "oi", "2"]) {
      expect(await say(notAName)).toContain("não parece um nome");
    }
    expect(await say("Adilson")).toContain("WhatsApp do cliente");
    expect(await say("***1424", "5511984981424")).toContain("Confirma?");
    expect(await say("1")).toContain("Agendado");

    expect(createAppointment).toHaveBeenCalledTimes(1);
    expect(createAppointment.mock.calls[0][0]).toMatchObject({
      customerName: "Adilson",
      whatsapp: "5511984981424",
      date: "2026-10-28",
      time: "17:30",
    });
  });

  it("depois do dia, lista os horários livres", async () => {
    const { say } = setup(["09:00", "09:30"]);
    await say("Agendar");
    await say("Corte");
    const answer = await say("amanhã");
    expect(answer).toContain("09:00  •  09:30");
    expect(await say("09:30")).toContain("nome do cliente");
  });

  it("dia sem horário livre pede outro dia", async () => {
    const { say } = setup([]);
    await say("Agendar");
    await say("Corte");
    expect(await say("amanhã")).toContain("outro dia");
    expect(await say("sexta")).toContain("outro dia");
  });

  it("aceita dia e hora na mesma mensagem", async () => {
    const { say } = setup();
    await say("Agendar");
    await say("Corte");
    expect(await say("amanhã às 17:30")).toContain("nome do cliente");
  });

  it("remarcação recusa horário ocupado sem encerrar a conversa", async () => {
    const { say, checkSlot, rescheduleAppointment } = setup();
    rescheduleAppointment.mockRejectedValueOnce(
      new AppError("Horário indisponível para este profissional", 409)
    );

    expect(await say("remarcar")).toContain("Joana");
    expect(await say("Joana")).toContain("Para que dia?");
    expect(await say("amanhã")).toContain("Que horas?");
    expect(await say("10:00")).toContain("ocupados");
    expect(checkSlot).toHaveBeenLastCalledWith(
      "shop-1", "service-1", "2026-10-28", "10:00",
      { appointmentId: "appt-1", staffId: "staff-1" }
    );
    expect(await say("17:30")).toContain("Confirma?");
    // Ocupado entre a pergunta e a confirmação.
    expect(await say("1")).toContain("Digite outro horário");
    expect(await say("18:00")).toContain("Confirma?");
    await say("1");
    expect(rescheduleAppointment).toHaveBeenCalledTimes(2);
    expect(rescheduleAppointment.mock.calls[1][1]).toMatchObject({ time: "18:00" });
  });
});

describe("agendamento com adicionais", () => {
  const addons = [{ addonId: "a1", name: "Hidratação", unitPrice: 20, durationMinutes: 15 }];

  it("oferece, soma no horário e envia na criação", async () => {
    const { say, createAppointment, checkSlot } = setup(null, addons);
    await say("Agendar");
    expect(await say("Corte")).toContain("Algum adicional?");
    expect(await say("5")).toContain("Não entendi");
    expect(await say("1")).toContain("Para que dia?");
    await say("amanhã");
    await say("17:30");
    expect(checkSlot.mock.calls.at(-1)).toContainEqual(["a1"]);
    await say("Adilson");
    expect(await say("***1424", "5511984981424")).toContain("Corte + Hidratação");
    await say("1");
    expect(createAppointment.mock.calls[0][0]).toMatchObject({ addonIds: ["a1"] });
  });

  it("pular segue sem adicional", async () => {
    const { say } = setup(null, addons);
    await say("Agendar");
    await say("Corte");
    expect(await say("pular")).toContain("Para que dia?");
  });
});

describe("encaixe com adicionais", () => {
  const addons = [{ addonId: "a1", name: "Hidratação", unitPrice: 20, durationMinutes: 15 }];

  it("oferece o adicional, não pede dia e envia para a fila", async () => {
    const { say, joinQueue } = setup(null, addons);
    await say("encaixe");
    expect(await say("Corte")).toContain("Algum adicional?");
    expect(await say("1")).not.toContain("Para que dia?");
    await say("Adilson");
    const summary = await say("***1424", "5511984981424");
    expect(summary).toContain("Corte + Hidratação");
    expect(summary).not.toContain(" às ");
    await say("1");
    expect(joinQueue.mock.calls[0][0]).toMatchObject({ addonIds: ["a1"] });
  });

  it("pular entra na fila sem adicional", async () => {
    const { say, joinQueue } = setup(null, addons);
    await say("encaixe");
    await say("Corte");
    await say("pular");
    await say("Adilson");
    await say("***1424", "5511984981424");
    await say("1");
    expect(joinQueue.mock.calls[0][0]).not.toHaveProperty("addonIds");
  });
});

describe("frases que abrem o encaixe", () => {
  it.each(["encaixe", "fazer um encaixe", "colocar na fila", "entrar na fila"])("%s", async (text) => {
    const { say } = setup();
    await say(text);
    expect(await say("Corte")).toContain("nome");
  });
});
