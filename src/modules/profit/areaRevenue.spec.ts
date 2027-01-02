import { describe, expect, it } from "vitest";
import { sumByArea } from "./areaRevenue";

const done = (serviceId: string, finalPrice: number, clientPackageId: string | null = null) => ({
  serviceId,
  finalPrice,
  service: null,
  clientPackageId,
});

describe("faturamento por modalidade", () => {
  const areas = new Map([["corte", "HAIR" as const], ["unha", "NAILS" as const]]);

  it("soma por modalidade e ignora sessão de pacote", () => {
    expect(
      sumByArea([done("corte", 50.1), done("corte", 20.2), done("unha", 30), done("unha", 99, "p1")], areas)
    ).toEqual([
      { label: "Cabelo", revenue: 70.3, count: 2 },
      { label: "Manicure e pedicure", revenue: 30, count: 1 },
    ]);
  });

  it("salão de uma modalidade não separa", () => {
    expect(sumByArea([done("corte", 50)], new Map([["corte", "HAIR" as const]]))).toEqual([]);
  });
});
