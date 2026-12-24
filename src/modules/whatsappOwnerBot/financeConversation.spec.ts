import { beforeEach, describe, expect, it, vi } from "vitest";
import { OwnerBotService } from "./ownerBotService";
import { InMemoryOwnerBotStore } from "./ownerBotStore";

const PHONE = "551199999999";
// Quinta, 24/12/2026, 22h em São Paulo (já é dia 25 em UTC).
const NOW = new Date("2026-12-25T01:00:00Z");

const figures = {
  cashReceived: 10,
  pixReceived: 20,
  cardReceived: 30,
  fiadoCreated: 0,
  fiadoPaid: 0,
  expenses: 0,
  commissions: 0,
  productSales: 0,
};

const openFiado = {
  id: "fiado-1",
  customerName: "Maria",
  whatsapp: "5511999999999",
  status: "PENDING",
  remainingAmount: 100,
  description: "Corte",
};

function setup() {
  const sent: string[] = [];
  const link = {
    id: "link-1",
    userId: "user-1",
    barbershopId: "shop-1",
    normalizedPhone: PHONE,
    linkedAt: NOW,
    user: { id: "user-1", name: "Dona Marina", role: "OWNER", active: true },
    barbershop: {
      id: "shop-1",
      name: "Studio Marina",
      businessSegment: "BARBERSHOP",
      whatsapp: PHONE,
      active: true,
    },
  };
  const actions = {
    shopTimezone: vi.fn(async () => "America/Sao_Paulo"),
    dayFigures: vi.fn(async () => figures),
    rangeFigures: vi.fn(async (_shop: string, _from: Date, _to: Date) => figures),
    cashSummary: vi.fn(async (_shop: string, _date: Date) => ({ summary: {}, totalMovements: 0 })),
    closeout: vi.fn(async (_shop: string, _date: Date) => ({ closedAt: null })),
    closeCashDay: vi.fn(async (..._args: unknown[]) => ({ cashDiscrepancy: -15 })),
    profitTrend: vi.fn(async () => [
      { period: "2026-11", revenue: 100, netProfit: 50, marginPercent: 50 },
      { period: "2026-12", revenue: 200, netProfit: 80, marginPercent: 40 },
    ]),
    listAppointments: vi.fn(async (_shop: string, _date: string) => []),
    insights: vi.fn(async (_shop: string, _preset: string, _range?: { from: Date; to: Date }) => ({
      kpis: { revenue: 500, completedServices: 5, avgTicket: 100, uniqueCustomers: 4 },
    })),
    listStaff: vi.fn(async () => [{ id: "staff-1", name: "João" }]),
    goals: vi.fn(async () => [
      {
        id: "goal-1",
        metric: "REVENUE",
        professionalId: "staff-1",
        target: 1000,
        current: 400,
        percentage: 40,
        startDate: new Date("2026-12-01T00:00:00Z"),
        endDate: new Date("2026-12-31T00:00:00Z"),
      },
    ]),
    listFiados: vi.fn(async () => [openFiado]),
    getFiado: vi.fn(async () => openFiado),
    addFiadoPayment: vi.fn(async (_input: Record<string, unknown>) => ({})),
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
    actions: actions as never,
    hasAccess: async () => true,
    now: () => NOW,
    isPaused: async () => false,
  });
  let id = 0;
  const say = async (text: string) => {
    await service.handleIncoming({ messageId: `m${++id}`, phone: PHONE, text });
    return sent[sent.length - 1];
  };
  return { say, actions };
}

describe("finanças pelo WhatsApp", () => {
  let bot: ReturnType<typeof setup>;
  beforeEach(() => {
    bot = setup();
  });

  it.each([
    ["a Maria pagou 50 do fiado no dinheiro", "cash"],
    ["a Maria pagou 50 do fiado no cartão de débito", "debit_card"],
    ["recebi 50 do fiado da Maria no pix", "pix"],
  ])("grava a forma de pagamento informada: %s", async (message, method) => {
    expect(await bot.say(message)).toContain("Confirma?");
    await bot.say("1");
    expect(bot.actions.addFiadoPayment.mock.calls[0]?.[0]).toMatchObject({
      amount: 50,
      paymentMethod: method,
    });
  });

  it("sem forma de pagamento, pergunta antes de confirmar", async () => {
    expect(await bot.say("a Maria pagou 50 do fiado")).toContain("Como Maria pagou?");
    expect(await bot.say("débito")).toContain("Cartão de débito");
    await bot.say("1");
    expect(bot.actions.addFiadoPayment.mock.calls[0]?.[0]).toMatchObject({
      amount: 50,
      paymentMethod: "debit_card",
    });
  });

  it.each([
    ["caixa de ontem", "2026-12-23"],
    ["caixa do dia 20", "2026-12-20"],
    ["caixa de 05/12", "2026-12-05"],
    ["como foi o caixa sexta", "2026-12-18"],
    ["caixa de hoje", "2026-12-24"],
  ])("%s consulta o dia pedido", async (message, date) => {
    await bot.say(message);
    expect(bot.actions.dayFigures).toHaveBeenCalledWith("shop-1", date);
    expect(bot.actions.cashSummary.mock.calls[0][1].getDate()).toBe(Number(date.slice(8)));
  });

  it.each([
    ["faturamento de ontem", "2026-12-23"],
    ["faturamento do dia 20/12", "2026-12-20"],
    ["quanto fiz dia 30", "2026-11-30"],
    ["faturamento de 10 de dezembro", "2026-12-10"],
  ])("%s consulta o dia pedido", async (message, date) => {
    await bot.say(message);
    expect(bot.actions.dayFigures).toHaveBeenCalledWith("shop-1", date);
    expect(bot.actions.listAppointments).toHaveBeenCalledWith("shop-1", date);
  });

  it("data que não existe não vira hoje", async () => {
    expect(await bot.say("faturamento de 31/02")).toContain("Não entendi essa data");
    expect(bot.actions.dayFigures).not.toHaveBeenCalled();
  });

  it("semana passada vai de domingo a sábado da semana anterior", async () => {
    expect(await bot.say("faturamento da semana passada")).toContain("13/12 a 19/12");
    const range = bot.actions.insights.mock.calls[0][2]!;
    expect(range.from.toISOString()).toBe("2026-12-13T03:00:00.000Z");
    expect(range.to.toISOString()).toBe("2026-12-20T02:59:59.999Z");
  });

  it("caixa da semana passada soma o intervalo", async () => {
    await bot.say("caixa da semana passada");
    const [, from, to] = bot.actions.rangeFigures.mock.calls[0];
    expect(from.toISOString()).toBe("2026-12-13T03:00:00.000Z");
    expect(to.toISOString()).toBe("2026-12-20T02:59:59.999Z");
  });

  it("status do fechamento de ontem consulta ontem", async () => {
    expect(await bot.say("fechei o caixa ontem?")).toContain("Caixa de ontem");
    expect(bot.actions.closeout.mock.calls[0][1].getDate()).toBe(23);
  });

  it("não fecha o caixa de hoje quando o pedido é de outro dia", async () => {
    expect(await bot.say("fechamento do caixa de ontem")).toContain("só fecho o caixa de hoje");
    expect(bot.actions.closeCashDay).not.toHaveBeenCalled();
  });

  it("meta mostra o valor atingido", async () => {
    const answer = await bot.say("como está minha meta");
    expect(answer).toContain("Faturamento — João (01/12 a 31/12)");
    expect(answer).toMatch(/400,00 de R\$\s*1\.000,00 \(40%\)/);
  });

  it("fecha o caixa com o valor contado e mostra a falta", async () => {
    expect(await bot.say("fechar o caixa")).toContain("começou hoje");
    expect(await bot.say("50")).toContain("Quanto tem?");
    // Resposta que não é um valor repete a pergunta.
    expect(await bot.say("uns cinquenta")).toContain("Quanto tem?");
    // Saldo 50 + movimento 10 = 60 esperado; contou 45.
    const summary = await bot.say("45");
    expect(summary).toMatch(/Deveria ter na gaveta: R\$\s*60,00/);
    expect(summary).toMatch(/Falta: R\$\s*15,00/);
    expect(bot.actions.closeCashDay).not.toHaveBeenCalled();

    expect(await bot.say("CONFIRMAR")).toContain("Caixa de hoje fechado");
    expect(bot.actions.closeCashDay.mock.calls[0][3]).toMatchObject({
      balanceOpen: 50,
      cashReceived: 45,
    });
  });

  it("aceita gaveta e saldo zerados", async () => {
    await bot.say("fechar o caixa");
    await bot.say("0");
    expect(await bot.say("zero")).toMatch(/Falta: R\$\s*10,00/);
  });

  it.each([
    ["faturamento de 10/12 a 15/12", "2026-12-10", "2026-12-16", "10/12 a 15/12"],
    ["faturamento do dia 10 ao dia 15", "2026-12-10", "2026-12-16", "10/12 a 15/12"],
    ["faturamento de 10 a 15 de dezembro", "2026-12-10", "2026-12-16", "10/12 a 15/12"],
    ["faturamento entre 10/12 e 15/12", "2026-12-10", "2026-12-16", "10/12 a 15/12"],
    ["faturamento de 28/11 a 05/12", "2026-11-28", "2026-12-06", "28/11 a 05/12"],
    ["faturamento do dia 28 ao dia 30", "2026-11-28", "2026-12-01", "28/11 a 30/11"],
  ])("%s usa o intervalo inteiro", async (message, from, after, label) => {
    expect(await bot.say(message)).toContain(label);
    const range = bot.actions.insights.mock.calls[0][2]!;
    expect(range.from.toISOString()).toBe(`${from}T03:00:00.000Z`);
    expect(range.to.getTime()).toBe(Date.parse(`${after}T03:00:00.000Z`) - 1);
  });

  it("intervalo invertido não é aceito", async () => {
    expect(await bot.say("faturamento de 15/12 a 10/12")).toContain("Não entendi essa data");
  });

  it.each([
    ["comparar com a semana passada", ["2026-12-20", "2026-12-13"]],
    ["como foi essa semana comparado à semana passada", ["2026-12-20", "2026-12-13"]],
    ["comparar a semana passada com a retrasada", ["2026-12-13", "2026-12-06"]],
    ["comparar hoje com ontem", ["2026-12-24", "2026-12-23"]],
  ])("%s compara o período pedido", async (message, starts) => {
    expect(await bot.say(message)).toContain("Diferença");
    const froms = bot.actions.insights.mock.calls.map((call) => call[2]!.from.toISOString());
    expect(froms).toEqual(starts.map((day) => `${day}T03:00:00.000Z`));
    expect(bot.actions.profitTrend).not.toHaveBeenCalled();
  });

  it("comparativo por mês continua mensal", async () => {
    expect(await bot.say("faturamento vs mês passado")).toContain("2026-11");
  });
});
