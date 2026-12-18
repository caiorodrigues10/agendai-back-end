import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/libs/prismaClient", () => ({
  prisma: {
    barbershop: { findUnique: vi.fn() },
    user: { findUnique: vi.fn() },
    blockedEntity: { findFirst: vi.fn() },
  },
}));

import { prisma } from "@/libs/prismaClient";
import {
  ACCESS_ALLOWED,
  assertAccess,
  evaluateDashboardAccess,
  evaluateDomainPermission,
  evaluateOwnerLink,
  evaluateProductsInventoryAccess,
  evaluateSubscriptionAccess,
  evaluateUserCpfAccess,
} from "./accessPolicy";

const SHOP = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";

const barbershopFindUnique = vi.mocked(prisma.barbershop.findUnique);
const userFindUnique = vi.mocked(prisma.user.findUnique);
const blockedFindFirst = vi.mocked(prisma.blockedEntity.findFirst);

function shopBase(overrides: Record<string, unknown> = {}) {
  return {
    id: SHOP,
    // Por padrão o salão está dentro do trial de 30 dias.
    createdAt: new Date(Date.now() - 5 * 24 * 60 * 60 * 1000),
    active: true,
    adminPlanGrant: null,
    subscriptions: [],
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("evaluateSubscriptionAccess (regra única middlewares + bot)", () => {
  it("libera durante o trial de 30 dias", async () => {
    barbershopFindUnique.mockResolvedValue(shopBase() as never);
    expect(await evaluateSubscriptionAccess(SHOP)).toEqual(ACCESS_ALLOWED);
  });

  it("libera com adminPlanGrant ativo mesmo sem assinatura", async () => {
    barbershopFindUnique.mockResolvedValue(
      shopBase({
        createdAt: new Date("2026-01-01T00:00:00Z"),
        adminPlanGrant: { revokedAt: null },
      }) as never
    );
    // trial vencido (criado há mais de 30 dias): o grant segura o acesso
    const decision = await evaluateSubscriptionAccess(SHOP);
    expect(decision.allowed).toBe(true);
  });

  it("bloqueia trial vencido sem assinatura", async () => {
    barbershopFindUnique.mockResolvedValue(
      shopBase({ createdAt: new Date("2026-01-01T00:00:00Z") }) as never
    );
    const decision = await evaluateSubscriptionAccess(SHOP);
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) {
      expect(decision.code).toBe("SUBSCRIPTION_REQUIRED");
      expect(decision.details?.shouldBlockOwnerCpfs).toBe(false);
    }
  });

  it("bloqueia salão inativo com SHOP_INACTIVE", async () => {
    barbershopFindUnique.mockResolvedValue(shopBase({ active: false }) as never);
    const decision = await evaluateSubscriptionAccess(SHOP);
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) expect(decision.code).toBe("SHOP_INACTIVE");
  });

  it("informa o status da assinatura bloqueada (PAST_DUE)", async () => {
    barbershopFindUnique.mockResolvedValue(
      shopBase({
        createdAt: new Date("2026-01-01T00:00:00Z"),
        subscriptions: [
          {
            status: "PAST_DUE",
            endDate: null,
            cancelDate: null,
            asaasCreditCardToken: null,
            plan: { name: "Pro" },
          },
        ],
      }) as never
    );
    const decision = await evaluateSubscriptionAccess(SHOP);
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) {
      expect(decision.details?.subscriptionStatus).toBe("PAST_DUE");
      expect(decision.details?.shouldBlockOwnerCpfs).toBe(true);
      expect(decision.message).toContain("atraso");
    }
  });
});

describe("evaluateDashboardAccess", () => {
  it("libera no trial (sempre Pro completo)", async () => {
    barbershopFindUnique.mockResolvedValue(shopBase() as never);
    expect(await evaluateDashboardAccess(SHOP)).toEqual(ACCESS_ALLOWED);
  });

  it("bloqueia plano Essencial (hasDashboard=false) com DASHBOARD_REQUIRED", async () => {
    barbershopFindUnique.mockResolvedValue(
      shopBase({
        createdAt: new Date("2026-01-01T00:00:00Z"),
        subscriptions: [{ status: "ACTIVE", plan: { hasDashboard: false } }],
      }) as never
    );
    const decision = await evaluateDashboardAccess(SHOP);
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) expect(decision.code).toBe("DASHBOARD_REQUIRED");
  });

  it("grant do admin vale mais que o plano vigente", async () => {
    barbershopFindUnique.mockResolvedValue(
      shopBase({
        createdAt: new Date("2026-01-01T00:00:00Z"),
        adminPlanGrant: { revokedAt: null, plan: { hasDashboard: true, name: "Pro" } },
        subscriptions: [{ status: "ACTIVE", plan: { hasDashboard: false } }],
      }) as never
    );
    expect(await evaluateDashboardAccess(SHOP)).toEqual(ACCESS_ALLOWED);
  });
});

describe("evaluateProductsInventoryAccess", () => {
  it("MASTER_ADMIN sempre passa", async () => {
    expect(await evaluateProductsInventoryAccess(SHOP, "MASTER_ADMIN")).toEqual(ACCESS_ALLOWED);
    expect(barbershopFindUnique).not.toHaveBeenCalled();
  });

  it("bloqueia plano sem dashboard com PRODUCTS_INVENTORY_REQUIRED", async () => {
    barbershopFindUnique.mockResolvedValue(
      shopBase({
        createdAt: new Date("2026-01-01T00:00:00Z"),
        subscriptions: [{ status: "ACTIVE", plan: { hasDashboard: false } }],
      }) as never
    );
    const decision = await evaluateProductsInventoryAccess(SHOP, "OWNER");
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) expect(decision.code).toBe("PRODUCTS_INVENTORY_REQUIRED");
  });

  it("libera no trial", async () => {
    barbershopFindUnique.mockResolvedValue(shopBase() as never);
    expect(await evaluateProductsInventoryAccess(SHOP, "OWNER")).toEqual(ACCESS_ALLOWED);
  });
});

describe("evaluateUserCpfAccess", () => {
  it("libera usuário sem CPF", async () => {
    userFindUnique.mockResolvedValue({ cpf: null } as never);
    expect(await evaluateUserCpfAccess(USER)).toEqual(ACCESS_ALLOWED);
  });

  it("bloqueia CPF em inadimplência", async () => {
    userFindUnique.mockResolvedValue({ cpf: "12345678901" } as never);
    blockedFindFirst.mockResolvedValue({ id: "b1" } as never);
    const decision = await evaluateUserCpfAccess(USER);
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) expect(decision.code).toBe("CPF_BLOCKED");
  });
});

describe("evaluateOwnerLink (puro — vínculo/telefone)", () => {
  const link = {
    user: { role: "OWNER", active: true },
    barbershop: { active: true, whatsapp: "551199999999" },
  };

  it("aceita dono ativo com telefone igual", () => {
    expect(evaluateOwnerLink(link, "551199999999")).toEqual(ACCESS_ALLOWED);
  });

  it("recusa telefone diferente do cadastrado", () => {
    const decision = evaluateOwnerLink(link, "551188888888");
    expect(decision.allowed).toBe(false);
  });

  it("recusa papel que não seja OWNER", () => {
    const decision = evaluateOwnerLink(
      { ...link, user: { role: "STAFF", active: true } },
      "551199999999"
    );
    expect(decision.allowed).toBe(false);
  });

  it("recusa usuário ou estabelecimento inativo", () => {
    expect(
      evaluateOwnerLink({ ...link, user: { role: "OWNER", active: false } }, "551199999999").allowed
    ).toBe(false);
    expect(
      evaluateOwnerLink(
        { ...link, barbershop: { active: false, whatsapp: "551199999999" } },
        "551199999999"
      ).allowed
    ).toBe(false);
  });
});

describe("evaluateDomainPermission e assertAccess", () => {
  it("OWNER e MASTER_ADMIN têm acesso total", () => {
    expect(evaluateDomainPermission("OWNER")).toEqual(ACCESS_ALLOWED);
    expect(evaluateDomainPermission("MASTER_ADMIN")).toEqual(ACCESS_ALLOWED);
    expect(evaluateDomainPermission("STAFF").allowed).toBe(false);
  });

  it("assertAccess lança AppError com status 402 para assinatura", () => {
    expect(() =>
      assertAccess({ allowed: false, code: "SUBSCRIPTION_REQUIRED", message: "Sem plano" })
    ).toThrowError(expect.objectContaining({ statusCode: 402 }));
  });
});
