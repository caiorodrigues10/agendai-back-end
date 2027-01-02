/// <reference types="vitest/globals" />
import { advanceBooking, parseBookingAffirmation, parseBookingDate, startBooking, type AiBooking, type BookingGateway } from "./whatsappAiBooking";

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

  it("confirma com variações comuns, não só 'sim' exato", async () => {
    const deps = gateway();
    await talk(["1", "1", "amanhã", "1", "sim, pode confirmar"], deps);
    expect(deps.create).toHaveBeenCalledWith(expect.objectContaining({ customerName: "Maria" }));
  });

  it("emoji de positivo confirma e 'melhor não' desiste", async () => {
    const deps = gateway();
    await talk(["1", "1", "amanhã", "1", "👍"], deps);
    expect(deps.create).toHaveBeenCalledTimes(1);

    const deps2 = gateway();
    const end = await talk(["1", "1", "amanhã", "1", "melhor não"], deps2);
    expect(end.booking).toBeNull();
    expect(deps2.create).not.toHaveBeenCalled();
  });

  it("'atendente' no meio do fluxo sinaliza transferência humana", async () => {
    const deps = gateway();
    const end = await talk(["1", "atendente, por favor"], deps);
    expect(end.booking).toBeNull();
    expect(end.needsHuman).toBe(true);
  });

  it("comando não vira nome no passo de nome", async () => {
    const deps = gateway();
    // "1" (para mim) → conhecido "Maria" vai direto ao serviço; usa adulto
    // sem conhecido para cair no passo de nome.
    deps.findClientName = vi.fn().mockResolvedValue(null);
    const end = await talk(["1", "cancelar"], deps);
    expect(end.booking).toBeNull();
    expect(deps.create).not.toHaveBeenCalled();
  });

  it("parseBookingAffirmation cobre positivo/negativo/abort/humano", () => {
    expect(parseBookingAffirmation("sim")).toBe("yes");
    expect(parseBookingAffirmation("confirmado")).toBe("yes");
    expect(parseBookingAffirmation("não")).toBe("no");
    expect(parseBookingAffirmation("quero sair")).toBe("abort");
    expect(parseBookingAffirmation("atendente")).toBe("human");
    expect(parseBookingAffirmation("Maria Silva")).toBeNull();
  });

  it("entende datas e recusa as inválidas", () => {
    const tz = "America/Sao_Paulo";
    expect(parseBookingDate("05/01", tz, now)).toBe("2027-01-05");
    expect(parseBookingDate("31/02", tz, now)).toBeNull();
    expect(parseBookingDate("10/12/2026", tz, now)).toBeNull();
  });
});
describe("adicionais pelo WhatsApp", () => {
  it("oferece, soma no total e envia na reserva", async () => {
    const deps = gateway();
    deps.listStaff = undefined;
    deps.listAddons = vi.fn().mockResolvedValue([
      { serviceId: "s1", addonId: "a1", name: "Nail art", unitPrice: 15, durationMinutes: 20 },
    ]);
    const start = startBooking({ id: "shop", name: "Studio", timezone: "America/Sao_Paulo" }).booking!;
    const now = new Date("2026-12-17T12:00:00Z");
    let booking = start;
    const replies: string[] = [];
    for (const text of ["1", "1", "1", "20/12", "1", "sim"]) {
      const result = await advanceBooking(booking, text, "5511999999999", deps, now);
      replies.push(result.reply);
      booking = result.booking!;
    }
    expect(replies[1]).toContain("Nail art");
    expect(replies[4]).toContain("Nail art");
    expect(deps.create).toHaveBeenCalledWith(expect.objectContaining({ addonIds: ["a1"] }));
  });
});
