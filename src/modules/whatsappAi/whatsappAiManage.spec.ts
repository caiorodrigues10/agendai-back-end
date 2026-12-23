import { describe, expect, it, vi } from "vitest";
import { AppError } from "@/shared/errors/AppError";
import {
  advanceBooking,
  startBooking,
  type BookingGateway,
  type BookingReply,
} from "./whatsappAiBooking";
import { detectManageAction, startManage, type ManagedAppointment } from "./whatsappAiManage";

const SALON = { id: "shop-1", name: "Barbearia", timezone: "America/Sao_Paulo" };
const PHONE = "5511988887777";
const NOW = new Date("2026-12-23T12:00:00Z");

const appointment = (over: Partial<ManagedAppointment> = {}): ManagedAppointment => ({
  id: "a1",
  date: "2026-12-29",
  time: "11:00",
  serviceId: "s1",
  serviceName: "Corte + barba",
  staffId: "v1",
  staffName: "Vinicius Silva",
  customerName: "Mateus",
  ...over,
});

function makeGateway(over: Partial<BookingGateway> = {}) {
  return {
    isBookingEnabled: vi.fn(async () => true),
    findClientName: vi.fn(async () => "Mateus"),
    listServices: vi.fn(async () => [
      { id: "s1", name: "Corte + barba", price: 50, categoryName: null },
    ]),
    listStaff: vi.fn(async () => [
      { id: "v1", name: "Vinicius" },
      { id: "j1", name: "João" },
    ]),
    listSlots: vi.fn(async () => ["09:30", "11:00"]),
    listAppointments: vi.fn(async () => [appointment()]),
    create: vi.fn(async () => undefined),
    cancel: vi.fn(async () => undefined),
    reschedule: vi.fn(async () => undefined),
    ...over,
  } satisfies BookingGateway;
}

async function talk(first: BookingReply, texts: string[], gateway: BookingGateway) {
  let step = first;
  for (const text of texts) step = await advanceBooking(step.booking!, text, PHONE, gateway, NOW);
  return step;
}

describe("pedidos sobre horário marcado", () => {
  it.each([
    ["quero cancelar meu horário", "cancel"],
    ["remarcar", "reschedule"],
    ["meus horários", "list"],
    ["meus agendamentos", "list"],
    ["quero marcar meu horário", null],
    ["não quero cancelar", null],
  ])("%s → %s", (text, action) => {
    expect(detectManageAction(text)).toBe(action);
  });

  it("só cancela depois do sim", async () => {
    const gateway = makeGateway();
    const first = (await startManage(SALON, "cancel", PHONE, gateway))!;
    expect(first.reply).toContain("29/12/2026 às 11:00 — Corte + barba com Vinicius");
    const unclear = await talk(first, ["cancelar"], gateway);
    expect(gateway.cancel).not.toHaveBeenCalled();
    const done = await talk(unclear, ["sim"], gateway);
    expect(gateway.cancel).toHaveBeenCalledWith("shop-1", "a1");
    expect(done.booking).toBeNull();
  });

  it("remarca o horário escolhido com o mesmo profissional", async () => {
    const gateway = makeGateway({
      listAppointments: vi.fn(async () => [
        appointment(),
        appointment({ id: "a2", time: "15:00" }),
      ]),
    });
    const first = (await startManage(SALON, "reschedule", PHONE, gateway))!;
    await talk(first, ["2", "30/12", "1", "sim"], gateway);
    expect(gateway.listSlots).toHaveBeenCalledWith("shop-1", "s1", "2026-12-30", "v1", "a2");
    expect(gateway.reschedule).toHaveBeenCalledWith("shop-1", "a2", "2026-12-30", "09:30");
  });

  it("explica quando o prazo do salão já passou", async () => {
    const gateway = makeGateway({
      cancel: vi.fn(async () => {
        throw new AppError("O prazo para cancelar este agendamento foi encerrado", 409);
      }),
    });
    const done = await talk(
      (await startManage(SALON, "cancel", PHONE, gateway))!,
      ["sim"],
      gateway
    );
    expect(done.reply).toContain("prazo para cancelar");
  });

  it("não altera horário que deixou de ser deste número", async () => {
    const gateway = makeGateway();
    const first = (await startManage(SALON, "cancel", PHONE, gateway))!;
    vi.mocked(gateway.listAppointments!).mockResolvedValue([]);
    await talk(first, ["sim"], gateway);
    expect(gateway.cancel).not.toHaveBeenCalled();
  });
});

describe("escolha do profissional ao agendar", () => {
  it("usa o profissional escolhido nos horários e na reserva", async () => {
    const gateway = makeGateway();
    const done = await talk(
      startBooking(SALON),
      ["1", "1", "vinicius", "29/12", "1", "sim"],
      gateway
    );
    expect(gateway.listSlots).toHaveBeenCalledWith("shop-1", "s1", "2026-12-29", "v1");
    expect(gateway.create).toHaveBeenCalledWith(
      expect.objectContaining({ staffId: "v1", time: "09:30" })
    );
    expect(done.reply).toContain("com Vinicius");
  });

  it("sem preferência deixa o sistema escolher", async () => {
    const gateway = makeGateway();
    await talk(startBooking(SALON), ["1", "1", "3", "29/12", "1", "sim"], gateway);
    expect(gateway.create).toHaveBeenCalledWith(
      expect.not.objectContaining({ staffId: expect.anything() })
    );
  });

  it("com um profissional só, não pergunta", async () => {
    const gateway = makeGateway({ listStaff: vi.fn(async () => [{ id: "v1", name: "Vinicius" }]) });
    const step = await talk(startBooking(SALON), ["1", "1"], gateway);
    expect(step.booking?.step).toBe("date");
  });
});
