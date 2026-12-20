import { beforeEach, describe, expect, it, vi } from "vitest";
import { OwnerBotService, type OwnerBotAccessEvaluators } from "./ownerBotService";
import { InMemoryOwnerBotStore } from "./ownerBotStore";
import { ACCESS_ALLOWED, type AccessDecision } from "@/shared/services/accessPolicy";
import type { OwnerBotActions } from "./ownerBotActions";
import type { OwnerBotMessenger } from "./ownerBotMessenger";

const OWNER_PHONE = "551199999999";
const SHOP_PHONE = "551199999999";

function makeLink() {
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
  };
}

function makeRepo() {
  return {
    findActiveLinksByPhone: vi.fn(async () => [makeLink()]),
    findActiveLinksByUser: vi.fn(async () => []),
    logAction: vi.fn(async () => "log-1"),
    touchLink: vi.fn(async () => undefined),
    getPreferences: vi.fn(async () => null),
  };
}

function makeActions(): OwnerBotActions {
  return {
    insights: vi.fn(async () => ({
      period: "30d",
      kpis: { revenue: 1000 },
      inactiveCustomers: [],
      highlights: [],
    })),
    listAppointments: vi.fn(async () => []),
    listProducts: vi.fn(async () => []),
    createExpense: vi.fn(async () => ({ id: "expense-1", title: "produto", amount: 80 })),
  } as unknown as OwnerBotActions;
}

const DENIAL_MESSAGES: Record<string, string> = {
  CPF_BLOCKED: "Seu CPF está bloqueado por inadimplência. Regularize seu plano para continuar.",
  DASHBOARD_REQUIRED: "dashboard bloqueado",
  PRODUCTS_INVENTORY_REQUIRED: "produtos bloqueados",
};

function denied(code: string): AccessDecision {
  return {
    allowed: false,
    code: code as Extract<AccessDecision, { allowed: false }>["code"],
    message: DENIAL_MESSAGES[code] ?? "bloqueado",
  };
}

function buildService(
  options: {
    access?: OwnerBotAccessEvaluators;
    actions?: OwnerBotActions;
  } = {}
) {
  const sent: string[] = [];
  const messenger: OwnerBotMessenger = {
    send: vi.fn(async (_phone: string, text: string) => {
      sent.push(text);
      return true;
    }),
  };
  const actions = options.actions ?? makeActions();
  const service = new OwnerBotService({
    repo: makeRepo() as never,
    store: new InMemoryOwnerBotStore(),
    messenger,
    actions,
    hasAccess: async () => true,
    access: {
      cpf: async () => ACCESS_ALLOWED,
      dashboard: async () => ACCESS_ALLOWED,
      products: async () => ACCESS_ALLOWED,
      ...options.access,
    },
    now: () => new Date("2026-10-27T12:00:00Z"),
    isPaused: async () => false,
  });
  return { service, sent, actions };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("gate de capacidade por categoria no assistente", () => {
  it("plano sem dashboard bloqueia o financeiro com mensagem de upgrade", async () => {
    const { service, sent, actions } = buildService({
      access: { dashboard: async () => denied("DASHBOARD_REQUIRED") },
    });

    await service.handleIncoming({
      messageId: "m1",
      phone: OWNER_PHONE,
      text: "faturamento do mês",
    });

    expect(sent.join(" ")).toContain("relatórios e financeiro");
    expect(sent.join(" ")).toContain("upgrade");
    expect(actions.insights).not.toHaveBeenCalled();
  });

  it("plano sem produtos/estoque bloqueia consultas de estoque", async () => {
    const { service, sent, actions } = buildService({
      access: { products: async () => denied("PRODUCTS_INVENTORY_REQUIRED") },
    });

    await service.handleIncoming({ messageId: "m1", phone: OWNER_PHONE, text: "estoque" });

    expect(sent.join(" ")).toContain("plano Pro");
    expect(actions.listProducts).not.toHaveBeenCalled();
  });

  it("capacidade é re-checada na confirmação (não executa com plano bloqueado)", async () => {
    let dashboard: AccessDecision = ACCESS_ALLOWED;
    const { service, sent, actions } = buildService({
      access: { dashboard: async () => dashboard },
    });

    // Pedido passa: o plano ainda permite.
    await service.handleIncoming({ messageId: "m1", phone: OWNER_PHONE, text: "gastei 80" });
    expect(sent.join(" ")).toContain("Confirma?");

    // Entre o pedido e a confirmação o plano perde o dashboard.
    dashboard = denied("DASHBOARD_REQUIRED");
    await service.handleIncoming({ messageId: "m2", phone: OWNER_PHONE, text: "1" });

    expect(sent.join(" ")).toContain("relatórios e financeiro");
    expect(actions.createExpense).not.toHaveBeenCalled();
  });

  it("CPF bloqueado responde com a mensagem padrão e não executa", async () => {
    const { service, sent, actions } = buildService({
      access: { cpf: async () => denied("CPF_BLOCKED") },
    });

    await service.handleIncoming({ messageId: "m1", phone: OWNER_PHONE, text: "agenda de hoje" });

    expect(sent.join(" ")).toContain("CPF está bloqueado");
    expect(actions.listAppointments).not.toHaveBeenCalled();
  });

  it("categorias fora de FINANCEIRO/ESTOQUE não são bloqueadas pelo gate", async () => {
    const { service, sent, actions } = buildService({
      access: {
        dashboard: async () => denied("DASHBOARD_REQUIRED"),
        products: async () => denied("PRODUCTS_INVENTORY_REQUIRED"),
      },
    });

    await service.handleIncoming({ messageId: "m1", phone: OWNER_PHONE, text: "agenda de hoje" });

    expect(sent.join(" ")).not.toContain("upgrade");
    expect(actions.listAppointments).toHaveBeenCalled();
  });
});
