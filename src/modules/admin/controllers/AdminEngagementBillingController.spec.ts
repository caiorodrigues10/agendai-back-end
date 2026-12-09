import { describe, expect, it } from "vitest";
import { engagementBillingQuerySchema, paidMonthsEquivalent } from "./AdminEngagementBillingController";

describe("admin engagement billing", () => {
  it("conta ciclos anuais como doze meses equivalentes e mensais como um", () => {
    const cycles = new Map([["annual", "YEARLY"], ["monthly", "MONTHLY"]]);
    expect(paidMonthsEquivalent([
      { planId: "annual", _count: { _all: 1 } },
      { planId: "monthly", _count: { _all: 3 } },
    ], cycles, "MONTHLY")).toBe(15);
  });

  it("usa o ciclo atual apenas quando a fatura antiga não registrou o plano", () => {
    expect(paidMonthsEquivalent([
      { planId: null, _count: { _all: 2 } },
    ], new Map(), "YEARLY")).toBe(24);
  });

  it("limita filtro, cursor e busca da API", () => {
    expect(engagementBillingQuerySchema.parse({})).toEqual({ filter: "all" });
    expect(engagementBillingQuerySchema.safeParse({ filter: "arbitrary" }).success).toBe(false);
    expect(engagementBillingQuerySchema.safeParse({ search: "x".repeat(101) }).success).toBe(false);
    expect(engagementBillingQuerySchema.safeParse({ cursor: "bad" }).success).toBe(false);
  });
});
