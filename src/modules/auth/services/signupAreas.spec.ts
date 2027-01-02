import { describe, expect, it, vi } from "vitest";
import { saveSignupAreas } from "./signupAreas";

const fakeTx = () => ({ barbershop: { update: vi.fn() }, areaSchedule: { createMany: vi.fn() } });
const week = [{ dayOfWeek: 1, isOpen: true, openTime: "09:00", closeTime: "19:00" }];

describe("saveSignupAreas", () => {
  it("grava modalidades e horários no salão de beleza, sem repetir", async () => {
    const tx = fakeTx();
    await saveSignupAreas(tx as never, "loja", "HAIR_SALON", ["HAIR", "LASH", "HAIR"], week);
    expect(tx.barbershop.update).toHaveBeenCalledWith({ where: { id: "loja" }, data: { serviceAreas: ["HAIR", "LASH"] } });
    expect(tx.areaSchedule.createMany.mock.calls[0][0].data).toHaveLength(2);
  });

  it("não grava nada em barbearia ou sem marcação", async () => {
    const tx = fakeTx();
    await saveSignupAreas(tx as never, "loja", "BARBERSHOP", ["HAIR"], week);
    await saveSignupAreas(tx as never, "loja", "HAIR_SALON", [], week);
    expect(tx.barbershop.update).not.toHaveBeenCalled();
  });
});
