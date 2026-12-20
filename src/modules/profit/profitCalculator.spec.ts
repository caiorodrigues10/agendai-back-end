import { describe, expect, it } from "vitest";
import { calculateProfit } from "./profitCalculator";

const base = {
  expenses: [],
  queueItems: [],
  retail: { netRevenue: 0, cogs: 0 },
  settings: { defaultTaxRate: 0, defaultCommission: 0 },
};
const appointment = { staffId: "a", serviceId: "s", finalPrice: 100 };
const commission = { professionalId: "a", serviceId: "s", amount: 30 };

describe("Lucro do período", () => {
  it.each([1, 2, 3])("conta uma vez cada comissão de %i atendimentos iguais", (count) => {
    const result = calculateProfit({
      ...base,
      appointments: Array.from({ length: count }, () => appointment),
      commissions: Array.from({ length: count }, () => commission),
    });
    expect(result.totals.commissionAmt).toBe(30 * count);
    expect(result.summary.netProfit).toBe(70 * count);
    expect(result.byStaff.get("a")?.commission).toBe(30 * count);
  });

  it("atribui rateio ao beneficiário, sem multiplicar por fila, agenda ou pacote", () => {
    const result = calculateProfit({
      ...base,
      appointments: [appointment, { ...appointment, clientPackageId: "pacote" }],
      queueItems: [{ serviceId: "s", completedBy: "a", finalPrice: 80 }],
      commissions: [
        commission,
        { ...commission, amount: 10.1 },
        { ...commission, professionalId: "b", amount: 9.9 },
      ],
    });
    expect(result.byStaff.get("a")).toEqual({ revenue: 180, commission: 40.1, count: 2 });
    expect(result.byStaff.get("b")).toEqual({ revenue: 0, commission: 9.9, count: 0 });
    expect(result.totals.netProfit).toBe(130);
  });
});
