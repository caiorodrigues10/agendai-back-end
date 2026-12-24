import { describe, expect, it, vi } from "vitest";

vi.mock("@/libs/prismaClient", () => ({ prisma: {} }));

import { detectReservationRequest, handleClientReservation } from "./clientReservationChat";

const item = {
  id: "r1",
  barbershopId: "shop",
  shopName: "Barbearia",
  timezone: "America/Sao_Paulo",
  productName: "Pomada",
  quantity: 1,
  expiresAt: new Date("2030-01-01T12:00:00Z"),
};

describe("reservas do cliente pelo WhatsApp", () => {
  it.each([
    ["minhas reservas", "list"],
    ["quero cancelar a reserva", "cancel"],
    ["não quero cancelar a reserva", null],
    ["cancelar meu horário", null],
  ])("%s", (text, expected) => expect(detectReservationRequest(text)).toBe(expected));

  it("só cancela depois do sim", async () => {
    const memory = new Map<string, unknown>();
    const store = {
      getBooking: vi.fn(async (key: string) => (memory.get(key) ?? null) as never),
      setBooking: vi.fn(async (key: string, value: unknown) => {
        memory.set(key, value);
      }),
    };
    const gateway = { list: vi.fn(async () => [item]), cancel: vi.fn() };
    const send = (text: string) =>
      handleClientReservation({ phone: "5511999999999", text, key: "k", store, gateway });

    await send("cancelar reserva");
    expect(gateway.cancel).not.toHaveBeenCalled();
    await send("sim");
    expect(gateway.cancel).toHaveBeenCalledOnce();
  });
});
