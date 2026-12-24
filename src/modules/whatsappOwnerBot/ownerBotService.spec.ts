import { beforeEach, describe, expect, it, vi } from "vitest";
import { OwnerBotService, type OwnerBotServiceDeps } from "./ownerBotService";
import { InMemoryOwnerBotStore } from "./ownerBotStore";
import { hashOwnerBotLinkCode } from "./linkCode";
import type { OwnerBotActions } from "./ownerBotActions";
import type { OwnerBotInsights } from "./ownerBotActions";
import type { OwnerBotMessenger } from "./ownerBotMessenger";

function emptyInsights(): OwnerBotInsights {
  return {
    period: "30d",
    kpis: {
      revenue: 1500,
      completedServices: 25,
      avgTicket: 60,
      expenses: 300,
      netProfit: 700,
      openFiado: 100,
      overdueFiado: 0,
      uniqueCustomers: 20,
      returningCustomerRate: 0.5,
    },
    byWeekday: [],
    byHour: [],
    topServices: [],
    byStaff: [],
    inactiveCustomers: [],
    highlights: [],
  };
}

const OWNER_PHONE = "551199999999";
const SHOP_PHONE = "551199999999";
const OTHER_PHONE = "551188888888";

function makeLink(overrides: Record<string, unknown> = {}) {
  return {
    id: "link-1",
    userId: "user-1",
    barbershopId: "shop-1",
    normalizedPhone: OWNER_PHONE,
    linkedAt: new Date("2026-10-01T00:00:00Z"),
    user: { id: "user-1", name: "Dona Marina", role: "OWNER", active: true },
    barbershop: {
      id: "shop-1",
      name: "Studio Marina",
      businessSegment: "HAIR_SALON",
      whatsapp: SHOP_PHONE,
      active: true,
    },
    ...overrides,
  };
}

function makeRepo(overrides: Record<string, unknown> = {}) {
  return {
    findActiveLinksByPhone: vi.fn(async () => [makeLink()]),
    findPendingLinkCode: vi.fn(async () => null),
    incrementLinkCodeAttempts: vi.fn(async () => ({ attempts: 1, maxAttempts: 5 })),
    consumeLinkCode: vi.fn(async () => undefined),
    findShop: vi.fn(async () => ({
      id: "shop-1",
      name: "Studio Marina",
      businessSegment: "HAIR_SALON",
      whatsapp: SHOP_PHONE,
      active: true,
    })),
    findUser: vi.fn(async () => ({
      id: "user-1",
      name: "Dona Marina",
      role: "OWNER",
      active: true,
    })),
    findActiveLinkByPhoneAndShop: vi.fn(async () => null),
    revokeLinksOfOtherUsers: vi.fn(async () => 0),
    createLink: vi.fn(async () => ({ id: "link-1" })),
    logAction: vi.fn(async () => "log-1"),
    touchLink: vi.fn(async () => undefined),
    revokeLink: vi.fn(async () => undefined),
    findActiveLinksByUser: vi.fn(async () => [
      {
        id: "link-1",
        barbershopId: "shop-1",
        normalizedPhone: OWNER_PHONE,
        linkedAt: new Date(),
        barbershop: makeLink().barbershop,
      },
    ]),
    getPreferences: vi.fn(async () => null),
    upsertPreferences: vi.fn(async () => ({})),
    markActionUndone: vi.fn(async () => undefined),
    ...overrides,
  };
}

function makeActions(overrides: Partial<OwnerBotActions> = {}): OwnerBotActions {
  return {
    listServices: vi.fn(async () => [
      { id: "service-1", name: "Corte", price: 60, avgTimeMinutes: 40 },
    ]),
    listAppointments: vi.fn(async () => []),
    listAppointmentsRange: vi.fn(async () => []),
    listWaitingQueue: vi.fn(async () => []),
    queueMetrics: vi.fn(async () => ({ waiting: 0, inService: 0 })),
    availability: vi.fn(async () => []),
    checkSlot: vi.fn(async () => undefined),
    createAppointment: vi.fn(async () => ({
      id: "appt-1",
      barbershopId: "shop-1",
      serviceId: "service-1",
      staffId: null,
      customerName: "Joana",
      whatsapp: OTHER_PHONE,
      date: new Date("2026-10-28T00:00:00Z"),
      time: "10:30",
      status: "CONFIRMED" as const,
      source: "WHATSAPP_OWNER_BOT" as const,
      serviceName: "Corte",
      servicePrice: 60,
      staffName: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    })),
    cancelAppointment: vi.fn(async () => undefined),
    rescheduleAppointment: vi.fn(async () => ({}) as never),
    checkIn: vi.fn(async () => ({ queueItemId: "queue-1" })),
    completeAppointment: vi.fn(async () => ({})),
    openDay: vi.fn(async () => ({ queue: [], appointments: [], billedAppointmentIds: [] })),
    completeQueueItem: vi.fn(async () => ({})),
    removeFromQueue: vi.fn(async () => undefined),
    markNoShow: vi.fn(async () => ({})),
    joinQueue: vi.fn(async () => ({}) as never),
    listWaitlist: vi.fn(async () => []),
    offerWaitlistSlot: vi.fn(async () => ({})),
    removeWaitlistEntry: vi.fn(async () => undefined),
    listClients: vi.fn(async () => []),
    getClient: vi.fn(
      async () => ({ id: "client-1", name: "Joana", whatsapp: OTHER_PHONE }) as never
    ),
    createClient: vi.fn(async () => ({}) as never),
    updateClient: vi.fn(async () => ({}) as never),
    listCrmClients: vi.fn(async () => []),
    getCrmClient: vi.fn(async () => ({})),
    insights: vi.fn(async () => emptyInsights()),
    periodProfit: vi.fn(async () => ({
      totals: {
        revenue: 0,
        directCosts: 0,
        overheadCosts: 0,
        operationalCosts: 0,
        taxAmount: 0,
        commissionAmt: 0,
        netProfit: 0,
        marginPercent: 0,
      },
      byService: [],
      byStaff: [],
    })),
    profitTrend: vi.fn(async () => []),
    cashSummary: vi.fn(async () => ({ summary: {}, totalMovements: 0 })),
    dayFigures: vi.fn(async () => ({
      cashReceived: 100,
      pixReceived: 50,
      cardReceived: 30,
      fiadoCreated: 0,
      fiadoPaid: 0,
      expenses: 0,
      commissions: 0,
      productSales: 0,
    })),
    computePeriodProfit: vi.fn(async () => ({
      totals: {},
      summary: {
        totalAppointments: 0,
        totalExpenses: 0,
        totalRevenue: 0,
        serviceRevenue: 0,
        productRevenue: 0,
        totalCommission: 0,
        totalTax: 0,
        directCosts: 0,
        overheadCosts: 0,
        operationalCosts: 0,
        netProfit: 0,
        marginPercent: 0,
      },
      byService: [],
      byStaff: [],
    })),
    closeout: vi.fn(async () => ({})),
    listExpenses: vi.fn(async () => []),
    expenseSummary: vi.fn(async () => ({ total: 0, byCategory: [] }) as never),
    createExpense: vi.fn(
      async () =>
        ({
          id: "expense-1",
          title: "produto",
          amount: 80,
          barbershopId: "shop-1",
        }) as never
    ),
    deleteExpense: vi.fn(async () => undefined),
    listFiados: vi.fn(async () => []),
    getFiado: vi.fn(async () => ({}) as never),
    fiadoSummary: vi.fn(async () => ({}) as never),
    addFiadoPayment: vi.fn(async () => ({})),
    chargeFiado: vi.fn(async () => ({})),
    commissions: vi.fn(async () => ({ data: [], total: 0 })),
    commissionSummary: vi.fn(async () => ({
      grossTotal: 0,
      commissionTotal: 0,
      byProfessional: [],
    })),
    goals: vi.fn(async () => []),
    goalProgress: vi.fn(async () => ({})),
    registerCashMovement: vi.fn(async () => ({})),
    closeCashDay: vi.fn(async () => ({ cashDiscrepancy: 0 })),
    listStaff: vi.fn(async () => []),
    listTimeOff: vi.fn(async () => []),
    updateService: vi.fn(async () => ({}) as never),
    createService: vi.fn(async () => ({}) as never),
    listServicePackages: vi.fn(async () => []),
    listClientPackages: vi.fn(async () => []),
    listVouchers: vi.fn(async () => []),
    reputation: vi.fn(async () => ({ averageRating: 0, totalReviews: 0 })),
    listProducts: vi.fn(async () => []),
    productReports: vi.fn(async () => ({})),
    stockAlerts: vi.fn(async () => []),
    actionLogs: vi.fn(async () => []),
    updatePreferences: vi.fn(async () => undefined),
    subscriptionStatus: vi.fn(async () => ({
      planName: "Pro",
      status: "ACTIVE",
      active: true,
      inTrial: false,
      trialEndsAt: null,
      endDate: null,
      cancelDate: null,
      price: 99,
    })),
    recentReviews: vi.fn(async () => []),
    sendCampaignToClients: vi.fn(async () => ({ sent: 0, failed: 0, skipped: 0 })),
    requestTimeOff: vi.fn(async () => ({})),
    deleteClient: vi.fn(async () => undefined),
    shopStatus: vi.fn(async () => ({})),
    setShopStatus: vi.fn(async () => undefined),
    schedule: vi.fn(async () => []),
    updateSchedule: vi.fn(async () => undefined),
    sendToShopClient: vi.fn(async () => ({ ok: true })),
    scheduleClientNotification: vi.fn(async () => ({ id: "notif-1" })),
    shopInstanceName: vi.fn(async () => "shop-123"),
    shopTimezone: vi.fn(async () => "America/Sao_Paulo"),
    ...overrides,
  } as OwnerBotActions;
}

function makeMessenger() {
  const sent: string[] = [];
  const messenger: OwnerBotMessenger = {
    send: vi.fn(async (_phone: string, text: string) => {
      sent.push(text);
      return true;
    }),
  };
  return { messenger, sent };
}

function buildService(options: {
  repo?: ReturnType<typeof makeRepo>;
  actions?: OwnerBotActions;
  hasAccess?: boolean;
  evaluateAccess?: OwnerBotServiceDeps["evaluateAccess"];
}) {
  const { messenger, sent } = makeMessenger();
  const store = new InMemoryOwnerBotStore();
  const service = new OwnerBotService({
    repo: options.repo as never,
    store,
    messenger,
    actions: options.actions,
    hasAccess: options.evaluateAccess ? undefined : async () => options.hasAccess ?? true,
    evaluateAccess: options.evaluateAccess,
    now: () => new Date("2026-10-27T12:00:00Z"),
    isPaused: async () => false,
  });
  return { service, sent, store };
}

describe("agenda em outro dia", () => {
  // "Hoje" no harness é terça, 27/10/2026.
  const cases: Array<[string, string]> = [
    ["E para o dia 28", "2026-10-28"],
    ["e o dia 28?", "2026-10-28"],
    ["e dia 28", "2026-10-28"],
    ["dia 28?", "2026-10-28"],
    ["e no dia 28", "2026-10-28"],
    ["pro dia 28", "2026-10-28"],
    ["e o 28?", "2026-10-28"],
    ["28/10?", "2026-10-28"],
    ["e 28 de outubro", "2026-10-28"],
    ["agenda dia 28", "2026-10-28"],
    ["como está o dia 28?", "2026-10-28"],
    ["quem está marcado dia 28?", "2026-10-28"],
    ["tem alguém no dia 28?", "2026-10-28"],
    ["o que tenho dia 28", "2026-10-28"],
    ["e amanhã?", "2026-10-28"],
    ["e depois de amanhã?", "2026-10-29"],
    ["e sexta?", "2026-10-30"],
    ["e na sexta-feira?", "2026-10-30"],
    ["e 28?", "2026-10-28"],
    ["E 28", "2026-10-28"],
    ["e dia 28", "2026-10-28"],
    ["e o 28", "2026-10-28"],
    ["e no 28?", "2026-10-28"],
    ["e pro 28", "2026-10-28"],
    ["e pra 28?", "2026-10-28"],
    ["e para o 28", "2026-10-28"],
    ["e 28/10", "2026-10-28"],
    ["e dia 28 de outubro", "2026-10-28"],
    ["então e o dia 28?", "2026-10-28"],
    ["mas e dia 28?", "2026-10-28"],
    ["e agora dia 28", "2026-10-28"],
    ["e o dia 28 também?", "2026-10-28"],
    ["e dia 28 como tá?", "2026-10-28"],
    ["e o dia 28 tem alguém?", "2026-10-28"],
    ["como tá dia 28", "2026-10-28"],
    ["como vai ser o dia 28?", "2026-10-28"],
    ["tem cliente dia 28?", "2026-10-28"],
    ["tem agendamento no dia 28?", "2026-10-28"],
    ["o que tem dia 28", "2026-10-28"],
    ["quantos clientes dia 28", "2026-10-28"],
    ["quem vem dia 28", "2026-10-28"],
    ["me mostra o dia 28", "2026-10-28"],
    ["mostra a agenda do dia 28", "2026-10-28"],
    ["ver dia 28", "2026-10-28"],
    ["quero ver o dia 28", "2026-10-28"],
    ["e p dia 28", "2026-10-28"],
    ["dia vinte e oito", "2026-10-28"],
    ["e o dia vinte e oito?", "2026-10-28"],
    ["agenda do dia 28", "2026-10-28"],
    ["no dia 28 tem alguém?", "2026-10-28"],
    ["e hj?", "2026-10-27"],
    ["e sábado?", "2026-10-31"],
    ["e nesse sábado", "2026-10-31"],
    ["e no próximo sábado?", "2026-10-31"],
    ["e sexta que vem", "2026-10-30"],
    ["e dia primeiro?", "2026-11-01"],
    ["e dia 1º", "2026-11-01"],
    ["agenda de sexta", "2026-10-30"],
  ];

  async function ask(texts: string[]) {
    const actions = makeActions({ availableSlots: vi.fn(async () => [{ time: "09:00" }]) } as never);
    const repo = makeRepo({ findActiveLinksByPhone: vi.fn(async () => [makeLink()]) });
    const { service, sent } = buildService({ repo, actions });
    for (const [index, text] of texts.entries()) {
      await service.handleIncoming({ messageId: `d${index}`, phone: OWNER_PHONE, text });
    }
    return { actions, reply: JSON.stringify(sent.at(-1)) };
  }

  it.each(cases)('depois de "agenda": %s', async (text, date) => {
    const { actions } = await ask(["agenda", text]);
    expect(actions.listAppointments).toHaveBeenLastCalledWith("shop-1", date);
  });

  it.each(cases)("sem consulta anterior: %s", async (text, date) => {
    const { actions } = await ask([text]);
    expect(actions.listAppointments).toHaveBeenLastCalledWith("shop-1", date);
  });

  it.each(["quero marcar dia 28", "e 2 horas", "quanto gastei dia 28"])(
    "não confunde com pergunta de agenda: %s",
    async (text) => {
      const { actions } = await ask([text]);
      expect(actions.listAppointments).not.toHaveBeenCalled();
    }
  );

  it.each(["tem vaga dia 28?", "horários livres dia 28", "tem horário na sexta?"])(
    "pergunta de vaga mostra horários: %s",
    async (text) => {
      const { reply } = await ask([text]);
      expect(reply).toContain("09:00");
    }
  );
});

describe("OwnerBotService", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("reconhece o número cadastrado no salão sem pedir código", async () => {
    let linked = false;
    const repo = makeRepo({
      findActiveLinksByPhone: vi.fn(async () => (linked ? [makeLink()] : [])),
      findOwnerShopsByPhone: vi.fn(async () => [{ barbershopId: "shop-1", userId: "user-1" }]),
      createLink: vi.fn(async () => {
        linked = true;
        return { id: "link-1" };
      }),
    });
    const { service } = buildService({ repo });

    await service.handleIncoming({ messageId: "auto-1", phone: OWNER_PHONE, text: "menu" });

    expect(repo.createLink).toHaveBeenCalledWith({
      userId: "user-1",
      barbershopId: "shop-1",
      normalizedPhone: OWNER_PHONE,
    });
  });

  it("não responde nada a número desconhecido", async () => {
    const repo = makeRepo({ findActiveLinksByPhone: vi.fn(async () => []) });
    const { service, sent } = buildService({ repo });

    await service.handleIncoming({ messageId: "m1", phone: OTHER_PHONE, text: "olá" });

    expect(sent).toHaveLength(0);
  });

  it("víncula o número com um código válido e confirma", async () => {
    const code = "AB12CD";
    const repo = makeRepo({
      findActiveLinksByPhone: vi.fn(async () => []),
      findPendingLinkCode: vi.fn(async () => ({
        id: "code-1",
        userId: "user-1",
        barbershopId: "shop-1",
        codeHash: hashOwnerBotLinkCode(code),
        attempts: 0,
        maxAttempts: 5,
        expiresAt: new Date("2026-10-27T12:05:00Z"),
        createdAt: new Date(),
      })),
    });
    const { service, sent } = buildService({ repo });

    await service.handleIncoming({
      messageId: "m1",
      phone: OWNER_PHONE,
      text: `VINCULAR ${code}`,
    });

    expect(repo.createLink).toHaveBeenCalledWith({
      userId: "user-1",
      barbershopId: "shop-1",
      normalizedPhone: OWNER_PHONE,
    });
    expect(repo.consumeLinkCode).toHaveBeenCalledWith("code-1");
    expect(sent.join(" ")).toContain("Studio Marina");
  });

  it("recusa o código quando o número não é o cadastrado no salão", async () => {
    const code = "AB12CD";
    const repo = makeRepo({
      findActiveLinksByPhone: vi.fn(async () => []),
      findPendingLinkCode: vi.fn(async () => ({
        id: "code-1",
        userId: "user-1",
        barbershopId: "shop-1",
        codeHash: hashOwnerBotLinkCode(code),
        attempts: 0,
        maxAttempts: 5,
        expiresAt: new Date("2026-10-27T12:05:00Z"),
        createdAt: new Date(),
      })),
    });
    const { service, sent } = buildService({ repo });

    await service.handleIncoming({ messageId: "m1", phone: OTHER_PHONE, text: code });

    expect(repo.createLink).not.toHaveBeenCalled();
    expect(sent.join(" ")).toContain("outro número");
  });

  it("recusa o vínculo quando o plano está sem acesso", async () => {
    const code = "AB12CD";
    const repo = makeRepo({
      findActiveLinksByPhone: vi.fn(async () => []),
      findPendingLinkCode: vi.fn(async () => ({
        id: "code-1",
        userId: "user-1",
        barbershopId: "shop-1",
        codeHash: hashOwnerBotLinkCode(code),
        attempts: 0,
        maxAttempts: 5,
        expiresAt: new Date("2026-10-27T12:05:00Z"),
        createdAt: new Date(),
      })),
    });
    const { service, sent } = buildService({ repo, hasAccess: false });

    await service.handleIncoming({ messageId: "m1", phone: OWNER_PHONE, text: code });

    expect(repo.createLink).not.toHaveBeenCalled();
    expect(sent.join(" ")).toContain("plano");
  });

  it("ignora mensagem repetida (mesmo id da Evolution)", async () => {
    const { service, sent } = buildService({ repo: makeRepo() });

    await service.handleIncoming({ messageId: "dup", phone: OWNER_PHONE, text: "ajuda" });
    await service.handleIncoming({ messageId: "dup", phone: OWNER_PHONE, text: "ajuda" });

    expect(sent).toHaveLength(1);
  });

  it("lista a agenda do dia", async () => {
    const actions = makeActions({
      listAppointments: vi.fn(async () => [
        {
          id: "appt-1",
          barbershopId: "shop-1",
          serviceId: "service-1",
          staffId: null,
          customerName: "Joana",
          whatsapp: OTHER_PHONE,
          date: new Date("2026-10-27T00:00:00Z"),
          time: "10:30",
          status: "CONFIRMED" as const,
          serviceName: "Corte",
          servicePrice: 60,
          staffName: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]),
    });
    const { service, sent } = buildService({ repo: makeRepo(), actions });

    await service.handleIncoming({ messageId: "m1", phone: OWNER_PHONE, text: "agenda" });

    expect(sent.join(" ")).toContain("10:30 — Joana");
  });

  it("agenda um horário depois da confirmação", async () => {
    const actions = makeActions();
    const { service, sent } = buildService({ repo: makeRepo(), actions });

    await service.handleIncoming({ messageId: "m1", phone: OWNER_PHONE, text: "agendar" });
    await service.handleIncoming({ messageId: "m2", phone: OWNER_PHONE, text: "1" });
    await service.handleIncoming({ messageId: "m3", phone: OWNER_PHONE, text: "amanha" });
    await service.handleIncoming({ messageId: "m4", phone: OWNER_PHONE, text: "10:30" });
    await service.handleIncoming({ messageId: "m5", phone: OWNER_PHONE, text: "Joana" });
    await service.handleIncoming({ messageId: "m6", phone: OWNER_PHONE, text: "11988888888" });
    expect(sent.join(" ")).toContain("Confirma?");

    await service.handleIncoming({ messageId: "m7", phone: OWNER_PHONE, text: "1" });

    expect(actions.createAppointment).toHaveBeenCalledWith(
      expect.objectContaining({
        serviceId: "service-1",
        customerName: "Joana",
        whatsapp: "5511988888888",
        date: "2026-10-28",
        time: "10:30",
      }),
      expect.objectContaining({ barbershopId: "shop-1", role: "OWNER" })
    );
    expect(sent.join(" ")).toContain("Agendado!");
  });

  it("não grava nada quando o dono recusa a confirmação", async () => {
    const actions = makeActions();
    const { service } = buildService({ repo: makeRepo(), actions });

    await service.handleIncoming({ messageId: "m1", phone: OWNER_PHONE, text: "agendar" });
    await service.handleIncoming({ messageId: "m2", phone: OWNER_PHONE, text: "1" });
    await service.handleIncoming({ messageId: "m3", phone: OWNER_PHONE, text: "amanha" });
    await service.handleIncoming({ messageId: "m4", phone: OWNER_PHONE, text: "10:30" });
    await service.handleIncoming({ messageId: "m5", phone: OWNER_PHONE, text: "Joana" });
    await service.handleIncoming({ messageId: "m6", phone: OWNER_PHONE, text: "11988888888" });
    await service.handleIncoming({ messageId: "m7", phone: OWNER_PHONE, text: "2" });

    expect(actions.createAppointment).not.toHaveBeenCalled();
  });

  it("cancela o horário escolhido após a confirmação", async () => {
    const actions = makeActions({
      listAppointments: vi.fn(async () => [
        {
          id: "appt-1",
          barbershopId: "shop-1",
          serviceId: "service-1",
          staffId: null,
          customerName: "Joana",
          whatsapp: OTHER_PHONE,
          date: new Date("2026-10-27T00:00:00Z"),
          time: "10:30",
          status: "CONFIRMED" as const,
          serviceName: "Corte",
          servicePrice: 60,
          staffName: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]),
    });
    const { service, sent } = buildService({ repo: makeRepo(), actions });

    await service.handleIncoming({ messageId: "m1", phone: OWNER_PHONE, text: "cancelar" });
    await service.handleIncoming({ messageId: "m2", phone: OWNER_PHONE, text: "1" });
    await service.handleIncoming({ messageId: "m3", phone: OWNER_PHONE, text: "1" });

    expect(actions.cancelAppointment).toHaveBeenCalledWith(
      "appt-1",
      expect.objectContaining({ barbershopId: "shop-1" })
    );
    expect(sent.join(" ")).toContain("cancelado");
  });

  it("encerrar atendimento pergunta valor e forma de pagamento quando há cobrança", async () => {
    const actions = makeActions({
      listAppointments: vi.fn(async () => [
        {
          id: "appt-1",
          barbershopId: "shop-1",
          serviceId: "service-1",
          staffId: null,
          customerName: "Joana",
          whatsapp: OTHER_PHONE,
          date: new Date("2026-10-27T00:00:00Z"),
          time: "10:30",
          status: "CHECKED_IN" as const,
          serviceName: "Consulta",
          servicePrice: 350,
          staffName: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]),
    });
    const { service, sent } = buildService({ repo: makeRepo(), actions });

    await service.handleIncoming({
      messageId: "m1",
      phone: OWNER_PHONE,
      text: "encerrar atendimento",
    });
    await service.handleIncoming({ messageId: "m2", phone: OWNER_PHONE, text: "1" });

    expect(sent.join(" ")).toContain("Qual o valor do atendimento");
    expect(actions.completeAppointment).not.toHaveBeenCalled();

    await service.handleIncoming({ messageId: "m3", phone: OWNER_PHONE, text: "350" });
    expect(sent.join(" ")).toContain("Forma de pagamento");
    expect(actions.completeAppointment).not.toHaveBeenCalled();

    await service.handleIncoming({ messageId: "m4", phone: OWNER_PHONE, text: "pix" });
    expect(actions.completeAppointment).not.toHaveBeenCalled();
    expect(sent.join(" ")).toContain("Confirma");

    await service.handleIncoming({ messageId: "m5", phone: OWNER_PHONE, text: "1" });

    expect(actions.completeAppointment).toHaveBeenCalledWith(
      "appt-1",
      expect.objectContaining({ barbershopId: "shop-1" }),
      { finalPrice: 350, paymentMethod: "pix" }
    );
  });

  const openDay = (): Awaited<ReturnType<OwnerBotActions["openDay"]>> => ({
    queue: [
      { id: "q1", status: "IN_CHAIR" as const, customerName: "Beto", serviceName: "Corte", price: 60, appointmentId: null },
      { id: "q2", status: "WAITING" as const, customerName: "Caio", serviceName: "Corte", price: 60, appointmentId: null },
    ],
    appointments: [
      { id: "a1", time: "00:00", status: "CHECKED_IN" as const, customerName: "Ana", serviceName: "Corte", price: 60 },
      { id: "a2", time: "00:00", status: "CHECKED_IN" as const, customerName: "Já Pago", serviceName: "Corte", price: 60 },
    ],
    billedAppointmentIds: ["a2"],
  });

  it.each(["encerrar todas", "encerrar todas as filas", "finalizar tudo", "fechar o dia", "encerra todos os atendimentos", "fechar as filas"])(
    "%s encerra o dia só depois de confirmar",
    async (text) => {
      const actions = makeActions({ openDay: vi.fn(async () => openDay()) });
      const { service, sent } = buildService({ repo: makeRepo(), actions });

      await service.handleIncoming({ messageId: "m1", phone: OWNER_PHONE, text });
      expect(sent.join(" ")).toContain("Encerrar o dia");
      expect(sent.join(" ")).not.toContain("Já Pago");
      expect(actions.completeAppointment).not.toHaveBeenCalled();

      await service.handleIncoming({ messageId: "m2", phone: OWNER_PHONE, text: "1" });
      expect(actions.completeAppointment).toHaveBeenCalledTimes(1);
      expect(actions.completeQueueItem).toHaveBeenCalledWith("q1", expect.anything());
      expect(actions.removeFromQueue).toHaveBeenCalledWith("q2", expect.anything());
      expect(sent.join(" ")).toContain("Dia encerrado");
    }
  );

  it.each(["tirar da fila", "remover da fila", "tirar alguém da fila"])(
    "%s remove quem só entrou na fila, sem cobrar",
    async (text) => {
      const actions = makeActions({ openDay: vi.fn(async () => openDay()) });
      const { service, sent } = buildService({ repo: makeRepo(), actions });
      for (const [index, message] of [text, "2", "1"].entries()) {
        await service.handleIncoming({ messageId: `t${index}`, phone: OWNER_PHONE, text: message });
      }
      expect(actions.removeFromQueue).toHaveBeenCalledWith("q2", expect.anything());
      expect(actions.completeQueueItem).not.toHaveBeenCalled();
      expect(actions.markNoShow).not.toHaveBeenCalled();
      expect(sent.join(" ")).toContain("Nada foi cobrado");
    }
  );

  it("tirar da fila quem fez check-in também marca falta", async () => {
    const day = openDay();
    day.queue = [{ ...day.queue[0], id: "q9", customerName: "Ana Lima", appointmentId: "a1" }];
    const actions = makeActions({ openDay: vi.fn(async () => day) });
    const { service, sent } = buildService({ repo: makeRepo(), actions });

    await service.handleIncoming({ messageId: "c1", phone: OWNER_PHONE, text: "a Ana foi embora" });
    expect(sent.join(" ")).toContain("marcar falta");
    expect(actions.markNoShow).not.toHaveBeenCalled();
    await service.handleIncoming({ messageId: "c2", phone: OWNER_PHONE, text: "1" });

    expect(actions.markNoShow).toHaveBeenCalledWith("a1", expect.anything());
    expect(actions.removeFromQueue).toHaveBeenCalledWith("q9", expect.anything());
  });

  it("encerrar também finaliza quem está só na fila", async () => {
    const actions = makeActions({ openDay: vi.fn(async () => openDay()) });
    const { service, sent } = buildService({ repo: makeRepo(), actions });

    for (const [index, text] of ["encerrar", "1", "60", "pix", "1"].entries()) {
      await service.handleIncoming({ messageId: `w${index}`, phone: OWNER_PHONE, text });
    }

    expect(sent.join(" ")).toContain("Beto");
    expect(actions.completeQueueItem).toHaveBeenCalledWith("q1", expect.anything(), {
      finalPrice: 60,
      paymentMethod: "pix",
    });
  });

  it("encerrar atendimento sem cobrança não pergunta valor", async () => {
    const actions = makeActions({
      listAppointments: vi.fn(async () => [
        {
          id: "appt-1",
          barbershopId: "shop-1",
          serviceId: "service-1",
          staffId: null,
          customerName: "Joana",
          whatsapp: OTHER_PHONE,
          date: new Date("2026-10-27T00:00:00Z"),
          time: "10:30",
          status: "CHECKED_IN" as const,
          serviceName: "Consulta inicial",
          servicePrice: 0,
          staffName: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]),
    });
    const { service, sent } = buildService({ repo: makeRepo(), actions });

    await service.handleIncoming({
      messageId: "m1",
      phone: OWNER_PHONE,
      text: "encerrar atendimento",
    });
    await service.handleIncoming({ messageId: "m2", phone: OWNER_PHONE, text: "1" });

    expect(sent.join(" ")).not.toContain("Qual o valor do atendimento");
    expect(sent.join(" ")).toContain("Confirma");
  });

  it("registra a ação executada na auditoria", async () => {
    const repo = makeRepo();
    const { service } = buildService({ repo });

    await service.handleIncoming({ messageId: "m1", phone: OWNER_PHONE, text: "ajuda" });

    expect(repo.touchLink).toHaveBeenCalledWith("link-1");
  });

  it("comando de escrita pede confirmação antes de lançar despesa", async () => {
    const actions = makeActions();
    const { service, sent } = buildService({ repo: makeRepo(), actions });

    await service.handleIncoming({
      messageId: "m1",
      phone: OWNER_PHONE,
      text: "gastei 80 de produto",
    });
    expect(actions.createExpense).not.toHaveBeenCalled();
    expect(sent.join(" ")).toContain("Confirma?");

    await service.handleIncoming({ messageId: "m2", phone: OWNER_PHONE, text: "1" });
    expect(actions.createExpense).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 80 }),
      expect.objectContaining({ barbershopId: "shop-1" })
    );
    expect(sent.join(" ")).toContain("Despesa lançada");
  });

  it("não lança despesa quando o dono responde 2", async () => {
    const actions = makeActions();
    const { service } = buildService({ repo: makeRepo(), actions });

    await service.handleIncoming({
      messageId: "m1",
      phone: OWNER_PHONE,
      text: "gastei 80 de produto",
    });
    await service.handleIncoming({ messageId: "m2", phone: OWNER_PHONE, text: "2" });

    expect(actions.createExpense).not.toHaveBeenCalled();
  });

  it("ação sensível exige CONFIRMAR (não aceita 'sim')", async () => {
    const actions = makeActions();
    const { service, sent } = buildService({ repo: makeRepo(), actions });

    await service.handleIncoming({
      messageId: "m1",
      phone: OWNER_PHONE,
      text: "fechar o caixa de hoje",
    });
    // Antes de confirmar, o dono informa o troco inicial e o que contou.
    await service.handleIncoming({ messageId: "m1a", phone: OWNER_PHONE, text: "0" });
    await service.handleIncoming({ messageId: "m1b", phone: OWNER_PHONE, text: "100" });
    expect(sent.join(" ")).toContain("CONFIRMAR");
    expect(actions.closeCashDay).not.toHaveBeenCalled();

    await service.handleIncoming({ messageId: "m2", phone: OWNER_PHONE, text: "sim" });
    expect(actions.closeCashDay).not.toHaveBeenCalled();

    await service.handleIncoming({ messageId: "m3", phone: OWNER_PHONE, text: "CONFIRMAR" });
    expect(actions.closeCashDay).toHaveBeenCalled();
  });

  it("responde bloqueado quando o assistente está bloqueado no salão", async () => {
    const repo = makeRepo({
      getPreferences: vi.fn(async () => ({
        enabled: true,
        blocked: true,
        blockedAt: new Date(),
        briefingEnabled: false,
        briefingTime: "07:30",
        summaryEnabled: false,
        summaryTime: "21:00",
        alertsEnabled: true,
        alertTypes: [],
        tone: "FRIENDLY",
        language: "pt-BR",
      })),
    });
    const { service, sent } = buildService({ repo });

    await service.handleIncoming({ messageId: "m1", phone: OWNER_PHONE, text: "agenda" });

    expect(sent.join(" ")).toContain("bloqueado");
  });

  it("comando de leitura financeira executa direto", async () => {
    const actions = makeActions();
    const { service, sent } = buildService({ repo: makeRepo(), actions });

    await service.handleIncoming({
      messageId: "m1",
      phone: OWNER_PHONE,
      text: "faturamento da semana",
    });

    expect(sent.join(" ")).toContain("R$");
    expect(actions.insights).toHaveBeenCalled();
  });

  it("desfaz a despesa lançada dentro da janela de 2 minutos", async () => {
    const actions = makeActions();
    const { service, sent } = buildService({ repo: makeRepo(), actions });

    await service.handleIncoming({
      messageId: "m1",
      phone: OWNER_PHONE,
      text: "gastei 80 de produto",
    });
    await service.handleIncoming({ messageId: "m2", phone: OWNER_PHONE, text: "1" });
    expect(actions.createExpense).toHaveBeenCalled();

    await service.handleIncoming({ messageId: "m3", phone: OWNER_PHONE, text: "desfazer" });
    expect(actions.deleteExpense).toHaveBeenCalledWith(
      "expense-1",
      expect.objectContaining({ barbershopId: "shop-1" })
    );
    expect(sent.join(" ")).toContain("Despesa apagada");
  });

  it("limita ações de escrita por minuto", async () => {
    const actions = makeActions();
    const { service, sent } = buildService({ repo: makeRepo(), actions });

    for (let index = 0; index < 11; index += 1) {
      await service.handleIncoming({
        messageId: `w${index}`,
        phone: OWNER_PHONE,
        text: `gastei ${index + 1} de produto`,
      });
      // "2" recusa a confirmação e limpa o fluxo sem contar nova escrita.
      await service.handleIncoming({
        messageId: `d${index}`,
        phone: OWNER_PHONE,
        text: "2",
      });
    }

    expect(sent.join(" ")).toContain("Muitas ações");
  });

  it("dono desativado perde o acesso mesmo com vínculo não revogado", async () => {
    const repo = makeRepo({
      findActiveLinksByPhone: vi.fn(async () => [
        makeLink({ user: { id: "user-1", name: "Dona Marina", role: "OWNER", active: false } }),
      ]),
    });
    const actions = makeActions();
    const { service, sent } = buildService({ repo, actions });

    await service.handleIncoming({ messageId: "m1", phone: OWNER_PHONE, text: "agenda de hoje" });

    expect(actions.listAppointments).not.toHaveBeenCalled();
    expect(sent).toHaveLength(0);
  });

  it("primeira escolha multi-unidade não entra em loop e repete o pedido original", async () => {
    const link2 = makeLink({
      id: "link-2",
      barbershopId: "shop-2",
      barbershop: {
        id: "shop-2",
        name: "Studio Centro",
        businessSegment: "HAIR_SALON",
        whatsapp: SHOP_PHONE,
        active: true,
      },
    });
    const repo = makeRepo({
      findActiveLinksByPhone: vi.fn(async () => [makeLink(), link2]),
    });
    const actions = makeActions();
    const { service, sent } = buildService({ repo, actions });

    await service.handleIncoming({ messageId: "m1", phone: OWNER_PHONE, text: "agenda de hoje" });
    expect(sent.join(" ")).toContain("unidades vinculadas");

    await service.handleIncoming({ messageId: "m2", phone: OWNER_PHONE, text: "2" });

    expect(actions.listAppointments).toHaveBeenCalledWith("shop-2", expect.any(String));
  });

  it("segunda confirmação da mesma operação não executa de novo", async () => {
    const actions = makeActions();
    const { service } = buildService({ repo: makeRepo(), actions });

    await service.handleIncoming({
      messageId: "m1",
      phone: OWNER_PHONE,
      text: "gastei 80 de produto",
    });
    await service.handleIncoming({ messageId: "m2", phone: OWNER_PHONE, text: "1" });
    await service.handleIncoming({ messageId: "m3", phone: OWNER_PHONE, text: "1" });

    expect(actions.createExpense).toHaveBeenCalledTimes(1);
  });

  it("falha transitória no lookup libera a mensagem para retry do BullMQ", async () => {
    let calls = 0;
    const repo = makeRepo({
      findActiveLinksByPhone: vi.fn(async () => {
        calls += 1;
        if (calls === 1) throw new Error("banco fora");
        return [makeLink()];
      }),
    });
    const { service, sent } = buildService({ repo });

    await expect(
      service.handleIncoming({ messageId: "m1", phone: OWNER_PHONE, text: "agenda de hoje" })
    ).rejects.toThrow("banco fora");

    await service.handleIncoming({ messageId: "m1", phone: OWNER_PHONE, text: "agenda de hoje" });
    expect(sent.join(" ")).not.toContain("Não encontrei um estabelecimento");
  });

  it("mantém o operationId entre lista, campo e confirmação", async () => {
    const actions = makeActions({
      listServices: vi.fn(async () => [
        { id: "service-1", name: "Corte", price: 60, avgTimeMinutes: 40 },
        { id: "service-2", name: "Coloração", price: 120, avgTimeMinutes: 60 },
      ]),
      updateService: vi.fn(
        async () =>
          ({
            id: "service-2",
            name: "Coloração",
            price: 70,
            avgTimeMinutes: 60,
            active: true,
          }) as never
      ),
    });
    const { service, store } = buildService({ repo: makeRepo(), actions });

    await service.handleIncoming({
      messageId: "s1",
      phone: OWNER_PHONE,
      text: "mudar o preço",
    });
    const firstState = await store.getState(OWNER_PHONE);
    const operationId = firstState?.operationId;
    expect(operationId).toBeTruthy();
    expect(firstState?.flow?.step).toBe("SELECT");

    await service.handleIncoming({
      messageId: "s2",
      phone: OWNER_PHONE,
      text: "2",
    });
    const selectedState = await store.getState(OWNER_PHONE);
    expect(selectedState?.operationId).toBe(operationId);
    expect(selectedState?.flow?.step).toBe("FIELD");

    await service.handleIncoming({
      messageId: "s3",
      phone: OWNER_PHONE,
      text: "70",
    });
    const amountState = await store.getState(OWNER_PHONE);
    expect(amountState?.operationId).toBe(operationId);
    expect(amountState?.flow?.step).toBe("CONFIRM");

    await service.handleIncoming({
      messageId: "s4",
      phone: OWNER_PHONE,
      text: "CONFIRMAR",
    });

    expect(actions.updateService).toHaveBeenCalledWith(
      "service-2",
      { price: 70 },
      expect.objectContaining({ barbershopId: "shop-1" })
    );
    expect((await store.getState(OWNER_PHONE))?.operationId).toBeUndefined();
  });

  it("cancela uma coleta genérica sem executar a escrita", async () => {
    const actions = makeActions();
    const { service, store } = buildService({ repo: makeRepo(), actions });

    await service.handleIncoming({
      messageId: "c1",
      phone: OWNER_PHONE,
      text: "mudar o preço",
    });
    await service.handleIncoming({
      messageId: "c2",
      phone: OWNER_PHONE,
      text: "parar",
    });

    expect(actions.updateService).not.toHaveBeenCalled();
    const state = await store.getState(OWNER_PHONE);
    expect(state?.flow).toBeUndefined();
    expect(state?.lastList).toBeUndefined();
    expect(state?.operationId).toBeUndefined();
  });

  it("cadastra o cliente somente depois da confirmação", async () => {
    const actions = makeActions({
      createClient: vi.fn(
        async () =>
          ({
            id: "client-1",
            name: "Maria",
            whatsapp: "5511988887777",
          }) as never
      ),
    });
    const { service } = buildService({ repo: makeRepo(), actions });

    await service.handleIncoming({
      messageId: "cc1",
      phone: OWNER_PHONE,
      text: "cadastrar cliente Maria 11988887777",
    });
    expect(actions.createClient).not.toHaveBeenCalled();

    await service.handleIncoming({
      messageId: "cc2",
      phone: OWNER_PHONE,
      text: "1",
    });
    expect(actions.createClient).toHaveBeenCalledWith(
      { name: "maria", whatsapp: "5511988887777" },
      expect.objectContaining({ barbershopId: "shop-1" })
    );
  });

  it("coleta a mensagem do cliente em um campo e usa idempotencyKey", async () => {
    const actions = makeActions({
      listClients: vi.fn(async () => [
        { id: "client-1", name: "João", whatsapp: "5511988887777" },
      ]) as never,
      sendToShopClient: vi.fn(async () => ({ ok: true })),
    });
    const { service, store } = buildService({ repo: makeRepo(), actions });

    await service.handleIncoming({
      messageId: "cm1",
      phone: OWNER_PHONE,
      text: "manda mensagem para o João",
    });
    expect(actions.sendToShopClient).not.toHaveBeenCalled();

    await service.handleIncoming({
      messageId: "cm2",
      phone: OWNER_PHONE,
      text: "Estou a caminho",
    });
    const operationId = (await store.getState(OWNER_PHONE))?.operationId;

    await service.handleIncoming({
      messageId: "cm3",
      phone: OWNER_PHONE,
      text: "1",
    });
    expect(actions.sendToShopClient).toHaveBeenCalledWith(
      "shop-1",
      "5511988887777",
      "Estou a caminho",
      expect.objectContaining({ idempotencyKey: operationId })
    );
  });

  it("revalida o plano na confirmação e permite retry depois do acesso voltar", async () => {
    let blocked = false;
    const evaluateAccess = vi.fn(async ({ requirements }) => {
      if (blocked && requirements?.includes("SUBSCRIPTION")) {
        return {
          allowed: false as const,
          code: "DASHBOARD_REQUIRED" as const,
          statusCode: 403,
          message: "sem dashboard",
          safeMessage: "Seu plano não inclui dashboard. Faça upgrade para o Pro.",
        };
      }
      return { allowed: true as const };
    });
    const actions = makeActions();
    const { service, store } = buildService({
      repo: makeRepo(),
      actions,
      evaluateAccess,
    });

    await service.handleIncoming({
      messageId: "a1",
      phone: OWNER_PHONE,
      text: "gastei 80 de produto",
    });
    blocked = true;
    await service.handleIncoming({
      messageId: "a2",
      phone: OWNER_PHONE,
      text: "1",
    });

    expect(actions.createExpense).not.toHaveBeenCalled();
    expect((await store.getState(OWNER_PHONE))?.flow?.step).toBe("CONFIRM");

    blocked = false;
    await service.handleIncoming({
      messageId: "a3",
      phone: OWNER_PHONE,
      text: "1",
    });
    expect(actions.createExpense).toHaveBeenCalledTimes(1);
  });

  it("não expõe erro interno nem PII na resposta e na auditoria", async () => {
    const repo = makeRepo();
    const actions = makeActions({
      createExpense: vi.fn(async () => {
        throw new Error("falha interna 11988887777");
      }),
    });
    const { service, sent } = buildService({ repo, actions });

    await service.handleIncoming({
      messageId: "e1",
      phone: OWNER_PHONE,
      text: "gastei 80 contato 11988887777",
    });
    await service.handleIncoming({
      messageId: "e2",
      phone: OWNER_PHONE,
      text: "1",
    });

    const output = sent.join(" ");
    expect(output).not.toContain("falha interna");
    expect(output).not.toContain("11988887777");
    const audit = JSON.stringify(repo.logAction.mock.calls);
    expect(audit).not.toContain("11988887777");
  });

  it("propaga a operationId como idempotencyKey no lançamento de caixa", async () => {
    const actions = makeActions();
    const { service } = buildService({ repo: makeRepo(), actions });

    await service.handleIncoming({
      messageId: "cash1",
      phone: OWNER_PHONE,
      text: "lançar entrada de 200 no caixa",
    });
    await service.handleIncoming({
      messageId: "cash2",
      phone: OWNER_PHONE,
      text: "CONFIRMAR",
    });

    expect(actions.registerCashMovement).toHaveBeenCalledWith(
      "shop-1",
      "user-1",
      expect.objectContaining({ amount: 200, idempotencyKey: expect.any(String) })
    );
  });

  it("aplica o limite diário de campanha antes do envio", async () => {
    const inactive = [
      {
        whatsapp: "5511988887777",
        customerName: "Maria",
        lastVisitAt: "2026-01-01",
        daysSince: 90,
        visits: 1,
      },
    ];
    const actions = makeActions({
      insights: vi.fn(async () => ({
        ...emptyInsights(),
        inactiveCustomers: inactive,
      })),
      sendCampaignToClients: vi.fn(async () => ({ sent: 1, failed: 0, skipped: 0 })),
    });
    const { service, sent } = buildService({ repo: makeRepo(), actions });

    await service.handleIncoming({
      messageId: "camp1",
      phone: OWNER_PHONE,
      text: "campanha para clientes sumidos",
    });
    await service.handleIncoming({
      messageId: "camp2",
      phone: OWNER_PHONE,
      text: "CONFIRMAR",
    });
    expect(actions.sendCampaignToClients).toHaveBeenCalledTimes(1);

    await service.handleIncoming({
      messageId: "camp3",
      phone: OWNER_PHONE,
      text: "campanha para clientes sumidos",
    });
    await service.handleIncoming({
      messageId: "camp4",
      phone: OWNER_PHONE,
      text: "CONFIRMAR",
    });

    expect(actions.sendCampaignToClients).toHaveBeenCalledTimes(1);
    expect(sent.join(" ")).toContain("Uma campanha já foi agendada para envio hoje");
  });
});

describe("confirmação com dados alterados", () => {
  it("não executa, mostra o resumo novo e só muda depois do novo sim", async () => {
    let price = 60;
    const updateService = vi.fn(async () => ({}) as never);
    const actions = makeActions({
      listServices: vi.fn(async () => [{ id: "service-1", name: "Corte", price, avgTimeMinutes: 40 }]),
      updateService,
    });
    const { service, sent } = buildService({ repo: makeRepo(), actions });
    const say = (messageId: string, text: string) =>
      service.handleIncoming({ messageId, phone: OWNER_PHONE, text });

    await say("s1", "mudar preço do corte para 70");
    if (!sent.at(-1)?.includes("CONFIRMAR")) await say("s1b", "1");
    expect(sent.at(-1)).toContain("de R$\u00a060,00");

    price = 65;
    await say("s2", "CONFIRMAR");
    expect(updateService).not.toHaveBeenCalled();
    expect(sent.at(-1)).toContain("Os dados mudaram");
    expect(sent.at(-1)).toContain("65,00");

    await say("s3", "CONFIRMAR");
    expect(updateService).toHaveBeenCalledTimes(1);
  });
});

describe("agendamento alterado entre a pergunta e o sim", () => {
  it("não cancela um horário que foi remarcado", async () => {
    let time = "10:00";
    const cancelAppointment = vi.fn(async () => undefined);
    const actions = makeActions({
      cancelAppointment,
      listAppointments: vi.fn(async () => [
        {
          id: "appt-1",
          customerName: "Joana",
          serviceName: "Corte",
          date: new Date("2026-10-27T00:00:00Z"),
          time,
          status: "CONFIRMED",
        },
      ]) as never,
    });
    const { service, sent } = buildService({ repo: makeRepo(), actions });
    const say = (messageId: string, text: string) =>
      service.handleIncoming({ messageId, phone: OWNER_PHONE, text });

    await say("c1", "cancelar");
    await say("c2", "1");
    time = "15:00";
    await say("c3", "1");

    expect(cancelAppointment).not.toHaveBeenCalled();
    expect(sent.at(-1)).toContain("mudou desde a pergunta");
  });
});
