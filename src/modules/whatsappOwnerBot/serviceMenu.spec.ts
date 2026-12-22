import { describe, expect, it, vi } from "vitest";
import { advanceBooking, type AiBooking, type BookingGateway } from "@/modules/whatsappAi/whatsappAiBooking";

const services = [
  { id: "1", name: "Corte degradê", price: 45, categoryName: "Cabelo" },
  { id: "2", name: "Corte social", price: 40, categoryName: "Cabelo" },
  { id: "3", name: "Barba completa", price: 35, categoryName: "Barba" },
];

describe("menu por tipo no atendimento ao cliente", () => {
  it("tipo → serviço com preço → total na confirmação", async () => {
    const gateway = {
      listServices: vi.fn(async () => services),
      listSlots: vi.fn(async () => ["14:00"]),
      findClientName: vi.fn(async () => "Ana"),
    } as unknown as BookingGateway;
    let booking: AiBooking = {
      barbershopId: "s",
      salonName: "Studio",
      timezone: "America/Sao_Paulo",
      step: "who",
    };
    const say = async (text: string) => {
      const result = await advanceBooking(booking, text, "5511999998888", gateway, new Date("2026-10-27T12:00:00Z"));
      booking = result.booking!;
      return result.reply;
    };

    expect(await say("1")).toContain("1. Barba\n2. Cabelo");
    expect(await say("cabelo")).toContain("1. Corte degradê — R$ 45,00");
    expect(await say("voltar")).toContain("Qual tipo");
    await say("2");
    expect(await say("corte social")).toContain("Para qual dia?");
    await say("amanhã");
    expect(await say("1")).toContain("Total: R$ 40,00");
  });
});
