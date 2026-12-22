import { describe, expect, it, vi } from "vitest";
import { advanceBooking, type AiBooking, type BookingGateway } from "./whatsappAiBooking";

const services = [
  { id: "1", name: "Corte", price: 40, durationMinutes: 45 },
  { id: "2", name: "Barba", price: 30, durationMinutes: 30 },
];

function setup(create = vi.fn(async (_input: unknown) => {})) {
  const gateway: BookingGateway = {
    isBookingEnabled: async () => true,
    findClientName: async () => "Ana",
    listServices: async () => services,
    // 15:00 não cabe: depois do corte (45 min) não há barba livre.
    listSlots: async () => ["14:00", "15:00"],
    acceptsPhoto: async () => true,
    uploadPhoto: vi.fn(async () => ({ imageId: "img", uploadSessionId: "sessao" })),
    create,
  };
  let booking: AiBooking | null = { barbershopId: "s", salonName: "Studio", timezone: "America/Sao_Paulo", step: "who" };
  const say = async (text: string, image?: { messageId: string }) => {
    const result = await advanceBooking(booking!, text, "5511999998888", gateway, new Date("2026-10-27T12:00:00Z"), image);
    booking = result.booking;
    return result;
  };
  return { gateway, create, say };
}

async function chooseBoth(say: ReturnType<typeof setup>["say"]) {
  await say("1");
  await say("corte");
  await say("mais");
  expect((await say("barba")).reply).toContain("Total: R$ 70,00");
}

describe("vários serviços e foto", () => {
  it("só oferece horário em que os dois cabem e cria em sequência com a foto", async () => {
    const { say, create } = setup();
    await chooseBoth(say);
    const times = (await say("amanhã")).reply;
    expect(times).toContain("1. 14:00");
    expect(times).not.toContain("2. 15:00");
    expect((await say("1")).reply).toContain("foto");
    expect((await say("[foto]", { messageId: "m" })).reply).toContain("Total: R$ 70,00");
    await say("sim");
    expect(create.mock.calls.map(([input]) => input)).toMatchObject([
      { serviceId: "1", time: "14:00", referenceImageIds: ["img"] },
      { serviceId: "2", time: "15:00" },
    ]);
  });

  it("avisa o que ficou reservado quando o segundo falha", async () => {
    const create = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("ocupado"));
    const { say } = setup(create);
    await chooseBoth(say);
    await say("amanhã");
    await say("1");
    await say("pular");
    const result = await say("sim");
    expect(result.reply).toContain("Não consegui reservar: Barba");
    expect(result.needsHuman).toBe(true);
  });
});
