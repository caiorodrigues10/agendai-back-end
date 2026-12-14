/// <reference types="vitest/globals" />
import { advanceBooking, parseBookingDate, startBooking, type AiBooking, type BookingGateway } from "./whatsappAiBooking";

const now = new Date("2026-12-14T15:00:00Z");
const phone = "5511988887777";

function gateway(): BookingGateway {
  return {
    isBookingEnabled: vi.fn().mockResolvedValue(true),
    findClientName: vi.fn().mockResolvedValue("Maria"),
    listServices: vi.fn().mockResolvedValue([{ id: "s1", name: "Corte" }]),
    listSlots: vi.fn().mockResolvedValue(["14:00", "14:30"]),
    create: vi.fn().mockResolvedValue(undefined),
  };
}

async function talk(messages: string[], deps: BookingGateway) {
  let step = startBooking({ id: "shop", name: "Navalha", timezone: "America/Sao_Paulo" });
  for (const message of messages) {
    step = await advanceBooking(step.booking as AiBooking, message, phone, deps, now);
  }
  return step;
}

describe("agendamento pelo WhatsApp", () => {
  it("criança pede só o nome e fica ligada ao responsável", async () => {
    const deps = gateway();
    const end = await talk(["2", "Pedro", "1", "amanhã", "2", "sim"], deps);

    expect(end.booking).toBeNull();
    expect(deps.create).toHaveBeenCalledWith(
      expect.objectContaining({
        customerName: "Pedro",
        responsibleName: "Maria",
        whatsapp: "11988887777",
        date: "2026-12-15",
        time: "14:30",
      })
    );
  });

  it("adulto pode ter número próprio", async () => {
    const deps = gateway();
    await talk(["3", "João", "11 97777-6666", "1", "hoje", "14:00", "sim"], deps);

    expect(deps.create).toHaveBeenCalledWith(
      expect.objectContaining({ whatsapp: "11977776666", responsibleWhatsapp: "11988887777" })
    );
  });

  it("não marca nada quando o cliente desiste", async () => {
    const deps = gateway();
    const end = await talk(["1", "sair"], deps);

    expect(end.booking).toBeNull();
    expect(deps.create).not.toHaveBeenCalled();
  });

  it("entende datas e recusa as inválidas", () => {
    const tz = "America/Sao_Paulo";
    expect(parseBookingDate("05/01", tz, now)).toBe("2027-01-05");
    expect(parseBookingDate("31/02", tz, now)).toBeNull();
    expect(parseBookingDate("10/12/2026", tz, now)).toBeNull();
  });
});