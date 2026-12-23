/// <reference types="vitest/globals" />

import { queueJoinStep, wantsToJoinQueue, type QueueJoinState } from "./whatsappAiQueueJoin";
import type { AiSalonContext } from "./whatsappAi.types";

const salon = {
  id: "shop-1",
  name: "Salão Teste",
  services: [{ name: "Corte" }],
} as unknown as AiSalonContext;
const PHONE = "5511999999999";

const gateway = (over = {}) => ({
  blocked: vi.fn(async () => null as string | null),
  knownName: vi.fn(async () => null as string | null),
  join: vi.fn(async () => undefined),
  ...over,
});

describe("entrar na fila pelo WhatsApp", () => {
  it.each(["entrar na fila", "quero entrar na fila", "me coloca na fila"])("'%s' inicia", (text) => {
    expect(wantsToJoinQueue(text)).toBe(true);
  });

  it.each(["como está a fila", "quero sair da fila", "fila"])("'%s' não inicia", (text) => {
    expect(wantsToJoinQueue(text)).toBe(false);
  });

  it("pede serviço, nome e confirmação antes de entrar", async () => {
    const g = gateway();
    let state: QueueJoinState | null = null;
    for (const text of ["entrar na fila", "1", "João Silva"]) {
      state = (await queueJoinStep(salon, state, PHONE, text, g))!.state;
    }
    expect(g.join).not.toHaveBeenCalled();
    await queueJoinStep(salon, state, PHONE, "1", g);
    expect(g.join).toHaveBeenCalledWith({
      barbershopId: "shop-1",
      serviceName: "Corte",
      customerName: "João Silva",
      whatsapp: PHONE,
    });
  });

  it("desistir não coloca na fila", async () => {
    const g = gateway();
    const state: QueueJoinState = { barbershopId: "shop-1", step: "confirm" };
    const step = await queueJoinStep(salon, state, PHONE, "2", g);
    expect(step!.state).toBeNull();
    expect(g.join).not.toHaveBeenCalled();
  });

  it("fila fechada responde o motivo", async () => {
    const g = gateway({ blocked: vi.fn(async () => "Fila encerrada") });
    const step = await queueJoinStep(salon, null, PHONE, "entrar na fila", g);
    expect(step).toEqual({ reply: "Fila encerrada", state: null });
  });
});
