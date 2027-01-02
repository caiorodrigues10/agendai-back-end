import { describe, expect, it, vi } from "vitest";
import { loadAddonSelection } from "./addonSelection";

const row = { id: "a1", serviceId: "s1", name: "Nail art", price: 15, avgTimeMinutes: 20 };
const db = { serviceAddon: { findMany: vi.fn(async () => [row]) } };

describe("adicionais do agendamento", () => {
  it("preço e tempo vêm do catálogo do salão", async () => {
    await expect(loadAddonSelection(db as never, "shop", "s1", ["a1"], true)).resolves.toEqual([
      { serviceId: "s1", addonId: "a1", name: "Nail art", unitPrice: 15, durationMinutes: 20, commissionable: true },
    ]);
    expect(db.serviceAddon.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { service: { barbershopId: "shop" }, serviceId: "s1", isPublic: true } })
    );
  });

  it("recusa adicional que não é do serviço", async () => {
    await expect(loadAddonSelection(db as never, "shop", "s1", ["outro"], true)).rejects.toThrow("adicionais");
  });
});
