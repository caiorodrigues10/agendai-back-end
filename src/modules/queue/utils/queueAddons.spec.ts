import { describe, expect, it } from "vitest";
import { queueAddonTotals } from "./queueAddons";
import { QueueRepository } from "../infra/repositories/QueueRepository";

describe("adicionais na fila", () => {
  const addons = [{ addonId: "a1", name: "Hidratação", unitPrice: 20.5, durationMinutes: 15 }];

  it("entra no nome, no tempo e no total do item", () => {
    const dto = (new QueueRepository() as any).mapToDTO({
      status: "WAITING",
      joinedAt: new Date(),
      service: { name: "Corte", avgTimeMinutes: 30 },
      addons,
    });
    expect(dto).toMatchObject({
      serviceName: "Corte + Hidratação",
      serviceAvgTimeMinutes: 45,
      addonsTotal: 20.5,
      addonsMinutes: 15,
    });
  });

  it("item antigo, sem a coluna, não muda", () => {
    expect(queueAddonTotals(null)).toEqual({ names: [], price: 0, minutes: 0 });
  });
});
