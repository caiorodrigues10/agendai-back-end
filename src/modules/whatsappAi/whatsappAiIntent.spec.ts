import { describe, expect, it } from "vitest";
import {
  detectAiIntent,
  isHumanTransferRequest,
  normalizeAiText,
  shouldEscalate,
} from "./whatsappAiIntent";

describe("normalizeAiText", () => {
  it("baixa a caixa, tira acento e pontuação", () => {
    expect(normalizeAiText("  Horário, por favor!  ")).toBe("horario por favor");
  });
});

describe("detectAiIntent", () => {
  it("detecta saudação", () => {
    const result = detectAiIntent("oi, tudo bem?");
    expect(result.intent).toBe("greeting");
    expect(result.confidence).toBeGreaterThan(0.5);
  });

  it("detecta 'boa noite' como saudação (e não pela letra 'oi' de 'noite')", () => {
    expect(detectAiIntent("boa noite").intent).toBe("greeting");
  });

  it("não trata palavra solta 'noite' como saudação", () => {
    expect(detectAiIntent("noite").intent).toBe("unknown");
  });

  it("detecta horário de funcionamento, e não agendamento", () => {
    const result = detectAiIntent("quero ver o horário de vocês");
    expect(result.intent).toBe("hours");
  });

  it("detecta agendamento", () => {
    expect(detectAiIntent("quero agendar um corte").intent).toBe("scheduling");
  });

  it("detecta remarcação", () => {
    expect(detectAiIntent("preciso remarcar meu horário").intent).toBe("reschedule");
  });

  it("detecta preço", () => {
    expect(detectAiIntent("quanto custa o corte?").intent).toBe("pricing");
  });

  it("detecta endereço", () => {
    expect(detectAiIntent("onde fica a loja?").intent).toBe("location");
  });

  it("detecta pedido de atendente humano", () => {
    expect(detectAiIntent("quero falar com um atendente").intent).toBe("human_transfer");
  });

  it("detecta despedida", () => {
    expect(detectAiIntent("valeu, tchau").intent).toBe("farewell");
  });

  it("devolve unknown com confiança baixa quando não entende", () => {
    const result = detectAiIntent("xyz abc def");
    expect(result.intent).toBe("unknown");
    expect(result.confidence).toBe(0.3);
  });

  it("ignora texto vazio", () => {
    expect(detectAiIntent("").intent).toBe("unknown");
    expect(detectAiIntent(null).intent).toBe("unknown");
  });

  it("reconhece 'reagendar' como remarcação", () => {
    expect(detectAiIntent("reagendar").intent).toBe("reschedule");
  });

  it("pedido de humano vence agendamento em empate", () => {
    expect(detectAiIntent("atendente, quero agendar").intent).toBe("human_transfer");
  });

  it("negação derruba agendamento ('não quero agendar, quanto custa?')", () => {
    expect(detectAiIntent("não quero agendar, quanto custa o corte?").intent).toBe("pricing");
  });

  it("sinônimos comuns de preço e endereço", () => {
    expect(detectAiIntent("custa quanto o corte?").intent).toBe("pricing");
    expect(detectAiIntent("onde vocês ficam?").intent).toBe("location");
  });
});

describe("shouldEscalate", () => {
  it("não transfere mensagem não entendida (recebe o menu)", () => {
    expect(shouldEscalate(detectAiIntent("xyz"))).toBe(false);
  });

  it("escala quando o cliente pede atendente", () => {
    expect(shouldEscalate(detectAiIntent("quero um atendente"))).toBe(true);
  });

  it("não escala em pergunta respondível", () => {
    expect(shouldEscalate(detectAiIntent("qual o endereço?"))).toBe(false);
  });
});

describe("isHumanTransferRequest", () => {
  it("reconhece o pedido explícito de pessoa", () => {
    expect(isHumanTransferRequest("me passa um atendente, por favor")).toBe(true);
    expect(isHumanTransferRequest("qual o preço?")).toBe(false);
  });
});

describe("agendamento x horário de funcionamento", () => {
  it.each([
    ["quero marcar um horário", "scheduling"],
    ["quero agendar um horário", "scheduling"],
    ["tem horário amanhã?", "scheduling"],
    ["queria um horário sábado", "scheduling"],
    ["qual o horário de funcionamento?", "hours"],
    ["tem horário de atendimento no domingo?", "hours"],
    ["que horas vocês abrem?", "hours"],
    ["quero cancelar meu horário", "cancel"],
  ])("%s => %s", (frase, intent) => {
    expect(detectAiIntent(frase).intent).toBe(intent);
  });

  it('não confunde "pacote ainda" com a saudação "e ai"', () => {
    expect(detectAiIntent("meu pacote ainda tem sessões?").intent).not.toBe("greeting");
  });
});
