import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.DATABASE_URL = "postgresql://test:test@127.0.0.1:5432/agendai_test?schema=public";
});

import {
  evaluateDashboardAccess,
  evaluateProductsInventoryAccess,
  evaluateSubscriptionAccess,
  type BarbershopAccessSnapshot,
} from "./barbershopAccessPolicy";

const NOW = new Date("2026-12-17T12:00:00.000Z");

function snapshot(overrides: Partial<BarbershopAccessSnapshot> = {}): BarbershopAccessSnapshot {
  return {
    id: "shop-1",
    createdAt: new Date("2026-01-01T12:00:00.000Z"),
    active: true,
    adminPlanGrant: null,
    subscriptions: [],
    ...overrides,
  };
}

describe("barbershopAccessPolicy", () => {
  it("libera o trial inicial mesmo sem assinatura", () => {
    const decision = evaluateSubscriptionAccess(
      snapshot({ createdAt: new Date("2026-12-01T12:00:00.000Z") }),
      NOW
    );

    expect(decision.allowed).toBe(true);
  });

  it("libera um grant administrativo ativo", () => {
    const decision = evaluateSubscriptionAccess(
      snapshot({
        adminPlanGrant: {
          revokedAt: null,
          plan: { name: "Pro", hasDashboard: true },
        },
      }),
      NOW
    );

    expect(decision.allowed).toBe(true);
  });

  it("nega assinatura vencida com código seguro", () => {
    const decision = evaluateSubscriptionAccess(
      snapshot({
        subscriptions: [
          {
            status: "PAST_DUE",
            endDate: null,
            cancelDate: null,
            asaasCreditCardToken: null,
            plan: { name: "Essencial", hasDashboard: false },
          },
        ],
      }),
      NOW
    );

    expect(decision.allowed).toBe(false);
    if (!decision.allowed) {
      expect(decision.code).toBe("SUBSCRIPTION_REQUIRED");
      expect(decision.safeMessage).not.toContain("atraso");
    }
  });

  it("preserva o período pago de uma assinatura cancelada", () => {
    const decision = evaluateSubscriptionAccess(
      snapshot({
        subscriptions: [
          {
            status: "CANCELED",
            endDate: new Date("2027-01-01T12:00:00.000Z"),
            cancelDate: NOW,
            asaasCreditCardToken: null,
            plan: { name: "Pro", hasDashboard: true },
          },
        ],
      }),
      NOW
    );

    expect(decision.allowed).toBe(true);
  });

  it("usa o plano efetivo para bloquear dashboard e estoque", () => {
    const basic = snapshot({
      subscriptions: [
        {
          status: "ACTIVE",
          endDate: null,
          cancelDate: null,
          asaasCreditCardToken: null,
          plan: { name: "Essencial", hasDashboard: false },
        },
      ],
    });

    expect(evaluateDashboardAccess(basic, NOW)).toMatchObject({
      allowed: false,
      code: "DASHBOARD_REQUIRED",
    });
    expect(evaluateProductsInventoryAccess(basic, NOW)).toMatchObject({
      allowed: false,
      code: "PRODUCTS_INVENTORY_REQUIRED",
    });
  });

  it("não bloqueia dashboard durante o trial", () => {
    const decision = evaluateDashboardAccess(
      snapshot({ createdAt: new Date("2026-12-01T12:00:00.000Z") }),
      NOW
    );

    expect(decision.allowed).toBe(true);
  });
});
