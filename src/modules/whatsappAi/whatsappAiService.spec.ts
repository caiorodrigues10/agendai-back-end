import type { BookingGateway } from "./whatsappAiBooking";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { WhatsAppAiService } from "./whatsappAiService";
import { InMemoryWhatsAppAiStore } from "./whatsappAiStore";
import type { WhatsAppAiMessenger } from "./whatsappAiMessenger";
import type { WhatsAppAiRepository } from "./whatsappAiRepository";
import type { AiSalonContext } from "./whatsappAi.types";
import type { InfoGateway } from "./whatsappAiInfo";

const AI_INSTANCE = "agendai-ia";
const PLATFORM_INSTANCE = "agendai-plataforma";
const SHOP_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_SHOP_ID = "22222222-2222-4222-8222-222222222222";
const CLIENT_PHONE = "5511999999999";

const salonContext: AiSalonContext = {
  id: SHOP_ID,
  name: "Studio Marina",
  whatsapp: "55118888888888",
  address: "Rua das Flores, 120",
  city: "São Paulo",
  latitude: null,
  longitude: null,
  timezone: "America/Sao_Paulo",
  businessSegment: "HAIR_SALON",
  openingMode: "SCHEDULE",
  manualStatus: "AUTO",
  schedules: [{ dayOfWeek: 1, isOpen: true, openTime: "09:00", closeTime: "18:00" }],
  services: [{ name: "Corte de cabelo", price: 60, avgTimeMinutes: 40 }],
};

function makeRepo(overrides: Record<string, unknown> = {}) {
  return {
    getAiSettings: vi.fn(async () => ({
      id: SHOP_ID,
      name: "Studio Marina",
      active: true,
      whatsappAiEnabled: true,
    })),
    getSalonContext: vi.fn(async () => salonContext),
    resolveSalonsByPhone: vi.fn(async () => [
      { id: SHOP_ID, name: "Studio Marina", source: "client_link" },
    ]),
    findOrCreateConversation: vi.fn(async () => ({ id: "conv-1", barbershopId: SHOP_ID })),
    createMessage: vi.fn(async (data: Record<string, unknown>) => ({
      id: "msg-1",
      ...data,
    })),
    updateConversationLastMessage: vi.fn(async () => undefined),
    createIntentLog: vi.fn(async () => ({ id: "log-1" })),
    transferToHuman: vi.fn(async () => ({ id: "conv-1", status: "TRANSFERRED_TO_HUMAN" })),
    findTransferredConversation: vi.fn(async () => null),
    returnToBot: vi.fn(async () => ({ id: "conv-1", status: "ACTIVE" })),
    listByBarbershop: vi.fn(async () => ({ conversations: [], total: 0, page: 1, limit: 20 })),
    findById: vi.fn(async () => ({ id: "conv-1", barbershopId: SHOP_ID, status: "ACTIVE" })),
    getMessages: vi.fn(async () => []),
    getIntentLogs: vi.fn(async () => ({ logs: [], total: 0, page: 1, limit: 20 })),
    getIntentStats: vi.fn(async () => ({
      total: 0,
      byIntent: {},
      byHandledBy: {},
      avgConfidence: 0,
    })),
    ...overrides,
  };
}

function makeMessenger() {
  const sent: Array<{ phone: string; text: string; instanceName?: string }> = [];
  const messenger: WhatsAppAiMessenger = {
    send: vi.fn(async (phone: string, text: string, instanceName?: string) => {
      sent.push({ phone, text, instanceName });
      return true;
    }),
  };
  return { messenger, sent };
}

function makeInfo(overrides: Partial<InfoGateway> = {}): InfoGateway {
  return {
    upcomingAppointments: vi.fn(async () => []),
    invoices: vi.fn(async () => []),
    pix: vi.fn(async () => ({ pixKey: null, instructions: null, pendingDeposits: [] })),
    offers: vi.fn(async () => ({ promotions: [], combos: [] })),
    queue: vi.fn(async () => ({ enabled: true, waitingCount: 0, mine: null })),
    loyalty: vi.fn(async () => ({
      programActive: false,
      clientFound: false,
      visitsRequired: 10,
      rewardDescription: "uma recompensa",
      totalVisits: 0,
      rewardsAvailable: 0,
      visitsToNextReward: 10,
      cashbackEnabled: false,
      cashbackBalance: 0,
    })),
    products: vi.fn(async () => []),
    ...overrides,
  };
}

function buildService(
  repo: ReturnType<typeof makeRepo>,
  messenger: WhatsAppAiMessenger,
  info: InfoGateway = makeInfo()
) {
  return new WhatsAppAiService({
    repo: repo as unknown as WhatsAppAiRepository,
    store: new InMemoryWhatsAppAiStore(),
    messenger,
    hasAccess: async () => true,
    now: () => new Date("2026-10-27T12:00:00Z"),
    info,
    // Sem acesso à agenda: cancelar/remarcar caem no atendente.
    booking: {} as BookingGateway,
  });
}

describe("atendente de IA — entrada em tempo real", () => {
  const originalAiInstance = process.env.EVOLUTION_AI_INSTANCE_NAME;
  const originalPlatformInstance = process.env.EVOLUTION_INSTANCE_NAME;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.EVOLUTION_AI_INSTANCE_NAME = AI_INSTANCE;
    process.env.EVOLUTION_INSTANCE_NAME = PLATFORM_INSTANCE;
  });

  afterEach(() => {
    if (originalAiInstance === undefined) delete process.env.EVOLUTION_AI_INSTANCE_NAME;
    else process.env.EVOLUTION_AI_INSTANCE_NAME = originalAiInstance;
    if (originalPlatformInstance === undefined) delete process.env.EVOLUTION_INSTANCE_NAME;
    else process.env.EVOLUTION_INSTANCE_NAME = originalPlatformInstance;
  });

  it("resolve o salão pelo número do cliente e responde", async () => {
    const repo = makeRepo();
    const { messenger, sent } = makeMessenger();
    const service = buildService(repo, messenger);

    const outcome = await service.handleIncoming({
      messageId: "MSG1",
      phone: CLIENT_PHONE,
      text: "qual o endereço?",
      instanceName: AI_INSTANCE,
    });

    expect(outcome.status).toBe("answered");
    expect(repo.resolveSalonsByPhone).toHaveBeenCalledWith(CLIENT_PHONE);
    expect(repo.getSalonContext).toHaveBeenCalledWith(SHOP_ID);
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toContain("Rua das Flores, 120");
    expect(sent[0].instanceName).toBe(AI_INSTANCE);
  });

  it("ignora mensagem da instância da plataforma (assistente do dono)", async () => {
    const repo = makeRepo();
    const { messenger, sent } = makeMessenger();
    const service = buildService(repo, messenger);

    const outcome = await service.handleIncoming({
      messageId: "MSG1",
      phone: CLIENT_PHONE,
      text: "qual o endereço?",
      instanceName: PLATFORM_INSTANCE,
    });

    expect(outcome).toEqual({ status: "ignored", reason: expect.stringContaining("plataforma") });
    expect(repo.resolveSalonsByPhone).not.toHaveBeenCalled();
    expect(sent).toHaveLength(0);
  });

  it("não processa a mesma mensagem duas vezes", async () => {
    const repo = makeRepo();
    const { messenger, sent } = makeMessenger();
    const service = buildService(repo, messenger);

    const message = {
      messageId: "MSG1",
      phone: CLIENT_PHONE,
      text: "oi",
      instanceName: AI_INSTANCE,
    };

    await service.handleIncoming(message);
    const second = await service.handleIncoming(message);

    expect(second.status).toBe("ignored");
    expect(sent).toHaveLength(1);
  });

  it("pergunta em qual unidade quando o cliente é de mais de um salão", async () => {
    const repo = makeRepo({
      resolveSalonsByPhone: vi.fn(async () => [
        { id: SHOP_ID, name: "Studio Marina", source: "client_link" },
        { id: OTHER_SHOP_ID, name: "Studio Center", source: "client_crm" },
      ]),
    });
    const { messenger, sent } = makeMessenger();
    const service = buildService(repo, messenger);

    const outcome = await service.handleIncoming({
      messageId: "MSG1",
      phone: CLIENT_PHONE,
      text: "oi",
      instanceName: AI_INSTANCE,
    });

    expect(outcome.status).toBe("clarify_shop");
    expect(sent[0].text).toContain("1. Studio Marina");
    expect(sent[0].text).toContain("2. Studio Center");
    expect(repo.getSalonContext).not.toHaveBeenCalled();
  });

  it("usa a unidade escolhida pelo cliente", async () => {
    const repo = makeRepo({
      resolveSalonsByPhone: vi.fn(async () => [
        { id: SHOP_ID, name: "Studio Marina", source: "client_link" },
        { id: OTHER_SHOP_ID, name: "Studio Center", source: "client_crm" },
      ]),
      getSalonContext: vi.fn(async (id: string) =>
        id === SHOP_ID
          ? salonContext
          : { ...salonContext, id: OTHER_SHOP_ID, name: "Studio Center" }
      ),
      getAiSettings: vi.fn(async (id: string) => ({
        id,
        name: id === SHOP_ID ? "Studio Marina" : "Studio Center",
        active: true,
        whatsappAiEnabled: true,
      })),
    });
    const { messenger, sent } = makeMessenger();
    const service = buildService(repo, messenger);

    await service.handleIncoming({
      messageId: "MSG1",
      phone: CLIENT_PHONE,
      text: "oi",
      instanceName: AI_INSTANCE,
    });
    const outcome = await service.handleIncoming({
      messageId: "MSG2",
      phone: CLIENT_PHONE,
      text: "2",
      instanceName: AI_INSTANCE,
    });

    expect(outcome.status).toBe("shop_selected");
    expect(repo.getSalonContext).toHaveBeenCalledWith(OTHER_SHOP_ID);
    expect(sent[1].text).toContain("Studio Center");
  });

  it("repete a lista quando a escolha é inválida", async () => {
    const repo = makeRepo({
      resolveSalonsByPhone: vi.fn(async () => [
        { id: SHOP_ID, name: "Studio Marina", source: "client_link" },
        { id: OTHER_SHOP_ID, name: "Studio Center", source: "client_crm" },
      ]),
    });
    const { messenger, sent } = makeMessenger();
    const service = buildService(repo, messenger);

    await service.handleIncoming({
      messageId: "MSG1",
      phone: CLIENT_PHONE,
      text: "oi",
      instanceName: AI_INSTANCE,
    });
    const outcome = await service.handleIncoming({
      messageId: "MSG2",
      phone: CLIENT_PHONE,
      text: "9",
      instanceName: AI_INSTANCE,
    });

    expect(outcome.status).toBe("clarify_shop");
    expect(sent).toHaveLength(2);
    expect(sent[1].text).toContain("1. Studio Marina");
  });

  it("ignora cliente sem salão vinculado", async () => {
    const repo = makeRepo({ resolveSalonsByPhone: vi.fn(async () => []) });
    const { messenger, sent } = makeMessenger();
    const service = buildService(repo, messenger);

    const outcome = await service.handleIncoming({
      messageId: "MSG1",
      phone: CLIENT_PHONE,
      text: "oi",
      instanceName: AI_INSTANCE,
    });

    expect(outcome).toEqual({
      status: "ignored",
      reason: "cliente sem salão vinculado",
    });
    expect(sent).toHaveLength(0);
  });

  it("ignora quando o salão está com a IA desativada", async () => {
    const repo = makeRepo({
      getAiSettings: vi.fn(async () => ({
        id: SHOP_ID,
        name: "Studio Marina",
        active: true,
        whatsappAiEnabled: false,
      })),
    });
    const { messenger, sent } = makeMessenger();
    const service = buildService(repo, messenger);

    const outcome = await service.handleIncoming({
      messageId: "MSG1",
      phone: CLIENT_PHONE,
      text: "oi",
      instanceName: AI_INSTANCE,
    });

    expect(outcome.status).toBe("ignored");
    expect(sent).toHaveLength(0);
  });

  it("ignora quando o salão não tem acesso (sem assinatura)", async () => {
    const repo = makeRepo();
    const { messenger, sent } = makeMessenger();
    const service = new WhatsAppAiService({
      repo: repo as unknown as WhatsAppAiRepository,
      store: new InMemoryWhatsAppAiStore(),
      messenger,
      hasAccess: async () => false,
    });

    const outcome = await service.handleIncoming({
      messageId: "MSG1",
      phone: CLIENT_PHONE,
      text: "oi",
      instanceName: AI_INSTANCE,
    });

    expect(outcome.status).toBe("ignored");
    expect(sent).toHaveLength(0);
  });

  it("atende na instância do próprio salão, sem depender do vínculo do cliente", async () => {
    const repo = makeRepo();
    const { messenger, sent } = makeMessenger();
    const service = buildService(repo, messenger);

    const outcome = await service.handleIncoming({
      messageId: "MSG1",
      phone: CLIENT_PHONE,
      text: "oi",
      instanceName: `shop-${SHOP_ID}`,
    });

    expect(outcome.status).toBe("answered");
    expect(repo.resolveSalonsByPhone).not.toHaveBeenCalled();
    expect(repo.getSalonContext).toHaveBeenCalledWith(SHOP_ID);
    expect(sent[0].instanceName).toBe(`shop-${SHOP_ID}`);
  });

  it("ignora instância de salão com id inválido", async () => {
    const repo = makeRepo();
    const { messenger, sent } = makeMessenger();
    const service = buildService(repo, messenger);

    const outcome = await service.handleIncoming({
      messageId: "MSG1",
      phone: CLIENT_PHONE,
      text: "oi",
      instanceName: "shop-nao-e-uuid",
    });

    expect(outcome.status).toBe("ignored");
    expect(sent).toHaveLength(0);
  });

  it(" transfere para humano quando o cliente pede atendente", async () => {
    const repo = makeRepo();
    const { messenger, sent } = makeMessenger();
    const service = buildService(repo, messenger);

    const outcome = await service.handleIncoming({
      messageId: "MSG1",
      phone: CLIENT_PHONE,
      text: "quero falar com um atendente",
      instanceName: AI_INSTANCE,
    });

    expect(outcome.status).toBe("answered");
    expect(repo.transferToHuman).toHaveBeenCalledWith("conv-1");
    expect(sent[0].text).toContain("atendente");
  });

  it("grava mensagem de entrada, resposta e log de intenção", async () => {
    const repo = makeRepo();
    const { messenger } = makeMessenger();
    const service = buildService(repo, messenger);

    await service.handleIncoming({
      messageId: "MSG1",
      phone: CLIENT_PHONE,
      text: "quanto custa o corte?",
      instanceName: AI_INSTANCE,
    });

    expect(repo.createMessage).toHaveBeenCalledWith(
      expect.objectContaining({ direction: "INBOUND", content: "quanto custa o corte?" })
    );
    expect(repo.createMessage).toHaveBeenCalledWith(
      expect.objectContaining({ direction: "OUTBOUND", intent: "pricing" })
    );
    expect(repo.createIntentLog).toHaveBeenCalledWith(
      expect.objectContaining({ barbershopId: SHOP_ID, intent: "pricing" })
    );
  });

  it("respeita o limite de respostas por minuto", async () => {
    const repo = makeRepo();
    const { messenger, sent } = makeMessenger();
    const service = buildService(repo, messenger);

    for (let index = 0; index < 11; index++) {
      await service.handleIncoming({
        messageId: `MSG${index}`,
        phone: CLIENT_PHONE,
        text: "oi",
        instanceName: AI_INSTANCE,
      });
    }

    expect(sent).toHaveLength(10);
  });

  it("ignora número curto demais (formato de grupo)", async () => {
    const repo = makeRepo();
    const { messenger, sent } = makeMessenger();
    const service = buildService(repo, messenger);

    const outcome = await service.handleIncoming({
      messageId: "MSG1",
      phone: "123456",
      text: "oi",
      instanceName: AI_INSTANCE,
    });

    expect(outcome.status).toBe("ignored");
    expect(sent).toHaveLength(0);
  });

  it("ignora mensagem sem texto", async () => {
    const repo = makeRepo();
    const { messenger, sent } = makeMessenger();
    const service = buildService(repo, messenger);

    const outcome = await service.handleIncoming({
      messageId: "MSG1",
      phone: CLIENT_PHONE,
      text: "   ",
      instanceName: AI_INSTANCE,
    });

    expect(outcome.status).toBe("ignored");
    expect(sent).toHaveLength(0);
  });
  it("unidade escolhida persiste na mensagem seguinte (sem re-perguntar)", async () => {
    const repo = makeRepo({
      resolveSalonsByPhone: vi.fn(async () => [
        { id: SHOP_ID, name: "Studio Marina", source: "client_link" },
        { id: OTHER_SHOP_ID, name: "Studio Center", source: "client_crm" },
      ]),
      getSalonContext: vi.fn(async (id: string) =>
        id === SHOP_ID
          ? salonContext
          : { ...salonContext, id: OTHER_SHOP_ID, name: "Studio Center" }
      ),
      getAiSettings: vi.fn(async (id: string) => ({
        id,
        name: id === SHOP_ID ? "Studio Marina" : "Studio Center",
        active: true,
        whatsappAiEnabled: true,
      })),
    });
    const { messenger, sent } = makeMessenger();
    const service = buildService(repo, messenger);

    await service.handleIncoming({
      messageId: "MSG1",
      phone: CLIENT_PHONE,
      text: "oi",
      instanceName: AI_INSTANCE,
    });
    await service.handleIncoming({
      messageId: "MSG2",
      phone: CLIENT_PHONE,
      text: "2",
      instanceName: AI_INSTANCE,
    });
    const outcome = await service.handleIncoming({
      messageId: "MSG3",
      phone: CLIENT_PHONE,
      text: "qual o endereço?",
      instanceName: AI_INSTANCE,
    });

    expect(outcome.status).toBe("answered");
    expect(repo.getSalonContext).toHaveBeenLastCalledWith(OTHER_SHOP_ID);
    expect(sent[sent.length - 1].text).toContain("Rua das Flores, 120");
  });

  it("avisa o dono quando o cliente pede atendente", async () => {
    const notifyHandoff = vi.fn(async () => undefined);
    const repo = makeRepo();
    const { messenger } = makeMessenger();
    const service = new WhatsAppAiService({
      repo: repo as unknown as WhatsAppAiRepository,
      store: new InMemoryWhatsAppAiStore(),
      messenger,
      hasAccess: async () => true,
      info: makeInfo(),
      notifyHandoff,
    });

    await service.handleIncoming({
      messageId: "H1",
      phone: CLIENT_PHONE,
      text: "quero falar com um atendente",
      instanceName: AI_INSTANCE,
    });

    expect(notifyHandoff).toHaveBeenCalledWith(SHOP_ID, CLIENT_PHONE, "conv-1");
  });

  it("devolver ao bot pelo painel encerra a pausa manual", async () => {
    const clearHumanPause = vi.fn(async () => undefined);
    const repo = makeRepo({
      findById: vi.fn(async () => ({
        id: "conv-1",
        barbershopId: SHOP_ID,
        phone: CLIENT_PHONE,
        status: "TRANSFERRED_TO_HUMAN",
      })),
    });
    const service = new WhatsAppAiService({
      repo: repo as unknown as WhatsAppAiRepository,
      store: new InMemoryWhatsAppAiStore(),
      messenger: makeMessenger().messenger,
      clearHumanPause,
    });

    await service.returnToBot("conv-1", SHOP_ID);

    expect(clearHumanPause).toHaveBeenCalledWith(SHOP_ID, CLIENT_PHONE);
    expect(repo.returnToBot).toHaveBeenCalledWith("conv-1");
  });

  it("conversa transferida fica com o humano até pedir para voltar ao bot", async () => {
    const repo = makeRepo({
      findTransferredConversation: vi.fn(async () => ({ id: "conv-human", barbershopId: SHOP_ID })),
      returnToBot: vi.fn(async () => ({ id: "conv-human", status: "ACTIVE" })),
    });
    const { messenger, sent } = makeMessenger();
    const service = buildService(repo, messenger);

    const held = await service.handleIncoming({
      messageId: "MSG1",
      phone: CLIENT_PHONE,
      text: "qual o preço do corte?",
      instanceName: AI_INSTANCE,
    });
    expect(held.status).toBe("transferred_human");
    expect(sent).toHaveLength(0);
    expect(repo.createMessage).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: "conv-human", direction: "INBOUND" })
    );

    const back = await service.handleIncoming({
      messageId: "MSG2",
      phone: CLIENT_PHONE,
      text: "voltar ao bot",
      instanceName: AI_INSTANCE,
    });
    expect(repo.returnToBot).toHaveBeenCalledWith("conv-human");
    expect(back.status).toBe("answered");
    expect(repo.transferToHuman).not.toHaveBeenCalled();
    expect(sent.at(-1)?.text).toContain("Voltei ao atendimento automático");
  });

  it("falha transitória libera a mensagem para o retry (não marca como processada)", async () => {
    let attempts = 0;
    const repo = makeRepo({
      getSalonContext: vi.fn(async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("banco fora");
        return salonContext;
      }),
    });
    const { messenger, sent } = makeMessenger();
    const service = buildService(repo, messenger);
    const message = {
      messageId: "MSG-RETRY",
      phone: CLIENT_PHONE,
      text: "qual o endereço?",
      instanceName: AI_INSTANCE,
    };

    await expect(service.handleIncoming(message)).rejects.toThrow("banco fora");
    const retry = await service.handleIncoming(message);

    expect(retry.status).toBe("answered");
    expect(sent).toHaveLength(1);
  });
});

describe("atendente de IA — painel/API", () => {
  it("processa a mensagem e devolve a resposta sem enviar ao WhatsApp", async () => {
    const repo = makeRepo();
    const { messenger, sent } = makeMessenger();
    const service = buildService(repo, messenger);

    const result = await service.processIncomingMessage(SHOP_ID, CLIENT_PHONE, "qual o preço?");

    expect(result.intent).toBe("pricing");
    expect(result.reply).toContain("Corte de cabelo");
    expect(result.conversationId).toBe("conv-1");
    expect(sent).toHaveLength(0);
  });

  it("rejeita conversa de outro salão", async () => {
    const repo = makeRepo({
      findById: vi.fn(async () => ({
        id: "conv-1",
        barbershopId: OTHER_SHOP_ID,
        status: "ACTIVE",
      })),
    });
    const { messenger } = makeMessenger();
    const service = buildService(repo, messenger);

    await expect(service.getConversationDetail("conv-1", SHOP_ID)).rejects.toMatchObject({
      statusCode: 403,
    });
  });

  it("rejeita conversa já finalizada", async () => {
    const repo = makeRepo({
      findById: vi.fn(async () => ({
        id: "conv-1",
        barbershopId: SHOP_ID,
        status: "CLOSED",
      })),
    });
    const { messenger } = makeMessenger();
    const service = buildService(repo, messenger);

    await expect(service.transferToHuman("conv-1", SHOP_ID)).rejects.toMatchObject({
      statusCode: 400,
    });
  });
});

describe("atendente de IA — sem acesso à agenda, cancelar e remarcar vão para um atendente", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.EVOLUTION_AI_INSTANCE_NAME = AI_INSTANCE;
    process.env.EVOLUTION_INSTANCE_NAME = PLATFORM_INSTANCE;
  });

  afterEach(() => {
    delete process.env.EVOLUTION_AI_INSTANCE_NAME;
    delete process.env.EVOLUTION_INSTANCE_NAME;
  });

  it.each([
    ["quero cancelar meu horário", "cancel"],
    ["preciso remarcar", "reschedule"],
  ])("%s transfere a conversa e responde com o próximo horário", async (text, intent) => {
    const repo = makeRepo();
    const { messenger, sent } = makeMessenger();
    const info = makeInfo({
      upcomingAppointments: vi.fn(async () => [
        { date: "2026-10-30", time: "14:00", serviceName: "Corte de cabelo" },
      ]),
    });
    const service = buildService(repo, messenger, info);

    const outcome = await service.handleIncoming({
      messageId: `MSG-${intent}`,
      phone: CLIENT_PHONE,
      text,
      instanceName: AI_INSTANCE,
    });

    expect(outcome.status).toBe("answered");
    if (outcome.status !== "answered") return;
    expect(outcome.intent).toBe(intent);
    expect(repo.transferToHuman).toHaveBeenCalledWith("conv-1");
    expect(info.upcomingAppointments).toHaveBeenCalledWith(
      SHOP_ID,
      CLIENT_PHONE,
      "America/Sao_Paulo"
    );
    expect(sent[0].text).toContain("atendente do Studio Marina");
    expect(sent[0].text).toContain("30/10 às 14h — Corte de cabelo");
  });

  it("depois da transferência, as mensagens seguintes ficam para o atendente", async () => {
    const repo = makeRepo({
      findTransferredConversation: vi.fn(async () => ({ id: "conv-1", barbershopId: SHOP_ID })),
    });
    const { messenger, sent } = makeMessenger();
    const service = buildService(repo, messenger);

    const outcome = await service.handleIncoming({
      messageId: "MSG-after",
      phone: CLIENT_PHONE,
      text: "pode ser na sexta?",
      instanceName: AI_INSTANCE,
    });

    expect(outcome.status).toBe("transferred_human");
    expect(sent).toHaveLength(0);
  });

  it("falha ao consultar os horários não impede o encaminhamento", async () => {
    const repo = makeRepo();
    const { messenger, sent } = makeMessenger();
    const info = makeInfo({
      upcomingAppointments: vi.fn(async () => {
        throw new Error("db fora");
      }),
    });
    const service = buildService(repo, messenger, info);

    await service.handleIncoming({
      messageId: "MSG-fail",
      phone: CLIENT_PHONE,
      text: "quero cancelar",
      instanceName: AI_INSTANCE,
    });

    expect(repo.transferToHuman).toHaveBeenCalled();
    expect(sent[0].text).toContain("atendente");
  });
});

describe("atendente de IA — consultas (nota fiscal, Pix, promoções, fila, fidelidade, produtos)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.EVOLUTION_AI_INSTANCE_NAME = AI_INSTANCE;
    process.env.EVOLUTION_INSTANCE_NAME = PLATFORM_INSTANCE;
  });

  afterEach(() => {
    delete process.env.EVOLUTION_AI_INSTANCE_NAME;
    delete process.env.EVOLUTION_INSTANCE_NAME;
  });

  async function ask(text: string, info: InfoGateway) {
    const repo = makeRepo();
    const { messenger, sent } = makeMessenger();
    const service = buildService(repo, messenger, info);
    const outcome = await service.handleIncoming({
      messageId: `MSG-${text}`,
      phone: CLIENT_PHONE,
      text,
      instanceName: AI_INSTANCE,
    });
    return { repo, sent, outcome };
  }

  it("nota fiscal: consulta pelo telefone do cliente e envia o link", async () => {
    const info = makeInfo({
      invoices: vi.fn(async () => [
        {
          number: "77",
          pdfUrl: "https://notas.exemplo/77.pdf",
          issuedAt: new Date("2026-10-20T12:00:00Z"),
          value: 60,
        },
      ]),
    });
    const { sent, repo } = await ask("me manda a nota fiscal", info);

    expect(info.invoices).toHaveBeenCalledWith(SHOP_ID, CLIENT_PHONE);
    expect(sent[0].text).toContain("https://notas.exemplo/77.pdf");
    expect(repo.transferToHuman).not.toHaveBeenCalled();
  });

  it("Pix: devolve a chave e o sinal pendente", async () => {
    const info = makeInfo({
      pix: vi.fn(async () => ({
        pixKey: "pix@studio.com",
        instructions: null,
        pendingDeposits: [
          {
            amount: 30,
            expiresAt: new Date("2026-10-28T15:00:00Z"),
            appointmentDate: "2026-10-30",
            appointmentTime: "14:00",
            serviceName: "Corte de cabelo",
          },
        ],
      })),
    });
    const { sent } = await ask("qual a chave pix?", info);

    expect(info.pix).toHaveBeenCalledWith(SHOP_ID, CLIENT_PHONE, new Date("2026-10-27T12:00:00Z"));
    expect(sent[0].text).toContain("pix@studio.com");
    expect(sent[0].text).toContain("sinal pendente");
  });

  it("promoções: lista as ativas do salão", async () => {
    const info = makeInfo({
      offers: vi.fn(async () => ({
        promotions: [],
        combos: [{ name: "Corte + Barba", price: 85 }],
      })),
    });
    const { sent } = await ask("tem alguma promoção?", info);

    expect(info.offers).toHaveBeenCalledWith(SHOP_ID, new Date("2026-10-27T12:00:00Z"));
    expect(sent[0].text).toContain("Corte + Barba");
  });

  it("fila: informa a posição do cliente", async () => {
    const info = makeInfo({
      queue: vi.fn(async () => ({
        enabled: true,
        waitingCount: 3,
        mine: {
          status: "WAITING" as const,
          position: 2,
          estimatedStartAt: null,
          serviceName: null,
        },
      })),
    });
    const { sent } = await ask("qual minha posição na fila?", info);

    expect(sent[0].text).toContain("2º da fila");
  });

  it("fidelidade: mostra o progresso", async () => {
    const info = makeInfo({
      loyalty: vi.fn(async () => ({
        programActive: true,
        clientFound: true,
        visitsRequired: 10,
        rewardDescription: "um corte grátis",
        totalVisits: 4,
        rewardsAvailable: 0,
        visitsToNextReward: 6,
        cashbackEnabled: false,
        cashbackBalance: 0,
      })),
    });
    const { sent } = await ask("quantos pontos eu tenho na fidelidade?", info);

    expect(sent[0].text).toContain("Faltam 6 visitas");
  });

  it("produtos: responde o produto citado", async () => {
    const info = makeInfo({
      products: vi.fn(async () => [
        {
          name: "Pomada Modeladora",
          description: null,
          price: 45,
          available: 5,
          unitLabel: "unidade",
        },
      ]),
    });
    const { sent } = await ask("vocês vendem pomada?", info);

    expect(sent[0].text).toContain("Pomada Modeladora");
  });

  it("preço de produto: 'quanto custa a pomada?' responde com o produto, não com a tabela de serviços", async () => {
    const info = makeInfo({
      products: vi.fn(async () => [
        {
          name: "Pomada Modeladora",
          description: null,
          price: 45,
          available: 5,
          unitLabel: "unidade",
        },
      ]),
    });
    const { sent } = await ask("quanto custa a pomada?", info);

    expect(sent[0].text).toContain("Pomada Modeladora");
    expect(sent[0].text).not.toContain("Corte de cabelo");
  });

  it("preço de serviço não consulta produtos", async () => {
    const info = makeInfo();
    const { sent } = await ask("quanto custa o corte de cabelo?", info);

    expect(info.products).not.toHaveBeenCalled();
    expect(sent[0].text).toContain("Corte de cabelo");
  });

  it("falha na consulta cai numa resposta segura (sem derrubar a conversa)", async () => {
    const info = makeInfo({
      invoices: vi.fn(async () => {
        throw new Error("db fora");
      }),
    });
    const { sent, outcome } = await ask("preciso da nota fiscal", info);

    expect(outcome.status).toBe("answered");
    expect(sent[0].text).toContain("Não consegui consultar");
    expect(sent[0].text).toContain("atendente");
  });
});

describe("pausa manual e mensagens não entendidas", () => {
  const build = (extra: Record<string, unknown>) => {
    process.env.EVOLUTION_AI_INSTANCE_NAME = AI_INSTANCE;
    const repo = makeRepo();
    const { messenger, sent } = makeMessenger();
    let misses = 0;
    const notifyHandoff = vi.fn(async () => undefined);
    const service = new WhatsAppAiService({
      repo: repo as unknown as WhatsAppAiRepository,
      store: new InMemoryWhatsAppAiStore(),
      messenger,
      hasAccess: async () => true,
      info: makeInfo(),
      isPausedByHuman: async () => false,
      countMisses: async (_key, missed) => (misses = missed ? misses + 1 : 0),
      notifyHandoff,
      ...extra,
    });
    const say = (messageId: string, text: string) =>
      service.handleIncoming({ messageId, phone: CLIENT_PHONE, text, instanceName: AI_INSTANCE });
    return { repo, sent, say, notifyHandoff };
  };

  it("grava no histórico o que chega durante a pausa, sem responder", async () => {
    const { repo, sent, say } = build({ isPausedByHuman: async () => true });
    await say("P1", "ainda estou esperando");
    expect(sent).toHaveLength(0);
    expect(repo.createMessage).toHaveBeenCalledWith(
      expect.objectContaining({ direction: "INBOUND", content: "ainda estou esperando" })
    );
  });

  it("avisa o dono só na segunda mensagem seguida não entendida", async () => {
    const { say, notifyHandoff } = build({});
    await say("U1", "xyz abc");
    expect(notifyHandoff).not.toHaveBeenCalled();
    await say("U2", "qwe rty");
    expect(notifyHandoff).toHaveBeenCalledWith(SHOP_ID, CLIENT_PHONE, "conv-1", "misunderstood");
  });
});

describe("cliente que já cumpriu todos os horários", () => {
  const before = process.env.EVOLUTION_AI_INSTANCE_NAME;
  beforeEach(() => void (process.env.EVOLUTION_AI_INSTANCE_NAME = AI_INSTANCE));
  afterEach(() => void (process.env.EVOLUTION_AI_INSTANCE_NAME = before));

  async function ask(text: string, finished: boolean) {
    const { messenger, sent } = makeMessenger();
    const service = new WhatsAppAiService({
      repo: makeRepo() as unknown as WhatsAppAiRepository,
      store: new InMemoryWhatsAppAiStore(),
      messenger,
      hasAccess: async () => true,
      info: makeInfo(),
      booking: {
        hasFinishedAll: async () => finished,
        isBookingEnabled: async () => false,
      } as unknown as BookingGateway,
    });
    await service.handleIncoming({
      messageId: text,
      phone: CLIENT_PHONE,
      text,
      instanceName: `shop-${SHOP_ID}`,
    });
    return sent;
  }

  it.each(["oi", "remarcar", "cancelar", "qual o endereço?"])("fica calado: %s", async (text) => {
    expect(await ask(text, true)).toHaveLength(0);
  });

  it("volta a responder quando ele pede para marcar", async () => {
    expect(await ask("quero agendar", true)).toHaveLength(1);
  });

  it("responde normalmente quem não se encaixa na regra", async () => {
    expect(await ask("qual o endereço?", false)).toHaveLength(1);
  });
});
