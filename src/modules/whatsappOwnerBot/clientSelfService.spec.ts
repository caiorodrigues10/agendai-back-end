import { describe, expect, it, vi } from "vitest";
import { detectClientRequest, replyToClient } from "./clientSelfService";

const appointment = {
  id: "a1", date: "2026-12-28", time: "14:00", serviceId: "s", serviceName: "Corte",
  staffId: "p", staffName: "Vinicius Silva", customerName: "Ana",
};

function setup(list = [appointment]) {
  let state: any = null;
  const cancel = vi.fn(async () => undefined);
  const deps = {
    salons: async () => [{ id: "shop-1", name: "Salão" }],
    timezone: async () => "America/Sao_Paulo",
    gateway: { listAppointments: vi.fn(async () => list), cancel } as any,
    link: async () => "https://exemplo/gerenciar?token=t",
    store: {
      getBooking: async () => state,
      setBooking: async (_: string, v: any) => void (state = v),
      allowReply: async () => true,
    },
  };
  return { ask: (text: string) => replyToClient("5511999999999", text, deps), cancel };
}

describe("pedidos do cliente no número da plataforma", () => {
  it("fica calado para qualquer outra mensagem", async () => {
    const { ask } = setup();
    for (const text of ["oi", "agendar", "meus horários", "sim"]) expect(await ask(text)).toBeNull();
  });

  it("remarcar devolve o link", async () => {
    expect(await setup().ask("quero remarcar")).toContain("gerenciar?token=t");
  });

  it("cancelar só cancela depois do sim", async () => {
    const { ask, cancel } = setup();
    expect(await ask("cancelar")).toContain("Quer mesmo cancelar");
    expect(cancel).not.toHaveBeenCalled();
    expect(await ask("sim")).toContain("cancelado ✅");
    expect(cancel).toHaveBeenCalledWith("shop-1", "a1");
  });

  it("não mantém o horário", async () => {
    const { ask, cancel } = setup();
    await ask("cancelar");
    expect(await ask("não")).toContain("continua marcado");
    expect(cancel).not.toHaveBeenCalled();
  });

  it("com dois horários pergunta qual", async () => {
    const { ask, cancel } = setup([appointment, { ...appointment, id: "a2", time: "16:00" }]);
    expect(await ask("cancelar")).toContain("Qual horário");
    await ask("2");
    await ask("sim");
    expect(cancel).toHaveBeenCalledWith("shop-1", "a2");
  });

  it("sem horário marcado não responde", async () => {
    expect(await setup([]).ask("cancelar")).toBeNull();
  });
});

describe("frases reconhecidas", () => {
  it.each([
    "remarca pra mim", "pode remarcar?", "remarcação", "remarque por favor", "vou remarcar",
    "reagenda pra mim", "preciso mudar meu horário", "quero trocar o dia", "dá pra alterar a data?",
    "muda meu horario", "troca meu horário pfv", "quero adiar", "consegue antecipar meu corte?",
    "quero marcar outro horário", "passar meu horário pra sexta", "remaqui meu horario",
  ])("remarcar: %s", (text) => expect(detectClientRequest(text)).toBe("reschedule"));

  it.each([
    "cancela pra mim", "canselar", "desmarca meu horario", "dismarcar", "cancelamento",
    "não vou poder ir", "quero desmarcar",
  ])("cancelar: %s", (text) => expect(detectClientRequest(text)).toBe("cancel"));

  it.each([
    "oi", "bom dia", "obrigado", "qual meu horário?", "não quero cancelar", "não precisa remarcar",
    "que dia é hoje", "ok, até lá",
  ])("silêncio: %s", (text) => expect(detectClientRequest(text)).toBeNull());
});
