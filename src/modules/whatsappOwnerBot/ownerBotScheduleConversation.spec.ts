import { describe, expect, it, vi } from "vitest";
import { AppError } from "@/shared/errors/AppError";
import { OwnerBotService } from "./ownerBotService";
import { InMemoryOwnerBotStore } from "./ownerBotStore";

const PHONE = "551199999999";

function setup() {
  const sent: string[] = [];
  const createAppointment = vi.fn(async (input: Record<string, string>) => ({
    ...input,
    serviceName: "Corte",
  }));
  const checkSlot = vi.fn(async (_shop: string, _service: string, _date: string, time: string) => {
    if (time === "03:00") throw new AppError("Horário fora da agenda do estabelecimento", 400);
    if (time === "10:00") throw new AppError("Horário indisponível (todos os profissionais ocupados)", 409);
  });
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
      createAppointment,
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
  return { say, createAppointment };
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
});
