/// <reference types="vitest/globals" />
import { assertAppointmentBookable } from "./assertAppointmentBookable";
import { createAppointmentSchema } from "../schemas/appointmentSchemas";
import { getShopOpenState } from "@/modules/barbershops/utils/getShopOpenState";

vi.mock("@/libs/prismaClient", () => ({ prisma: {} }));

vi.mock("@/shared/utils/assertPublicShopOperationalAccess", () => ({
  assertPublicShopOperationalAccess: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/modules/barbershops/utils/getShopOpenState", () => ({
  getShopOpenState: vi.fn(),
}));

type Row = { isOpen: boolean; openTime: string; closeTime: string };

const overnight: Row = { isOpen: true, openTime: "09:00", closeTime: "01:00" };
const normal: Row = { isOpen: true, openTime: "09:00", closeTime: "19:00" };
const closed: Row = { isOpen: false, openTime: "09:00", closeTime: "18:00" };

/** weekly[dayOfWeek] — 0 = domingo … 6 = sábado. */
function makeDb(weekly: Record<number, Row | null>, avgTimeMinutes = 30) {
  return {
    service: {
      findFirst: vi.fn().mockResolvedValue({ id: "svc-1", avgTimeMinutes, publicBookable: true }),
    },
    user: { count: vi.fn().mockResolvedValue(1) },
    schedule: {
      findUnique: vi.fn().mockImplementation(
        async (args: { where: { barbershopId_dayOfWeek: { dayOfWeek: number } } }) =>
          weekly[args.where.barbershopId_dayOfWeek.dayOfWeek] ?? null
      ),
    },
    calendarBlock: { findMany: vi.fn().mockResolvedValue([]) },
    appointment: { findMany: vi.fn().mockResolvedValue([]) },
  } as any;
}

const booking = (date: string, time: string) => ({
  barbershopId: "shop-1",
  serviceId: "svc-1",
  customerName: "Ana",
  whatsapp: "11999999999",
  date,
  time,
});

// 2026-09-03 = quinta (4), 2026-09-04 = sexta (5), 2026-09-05 = sábado (6)
const THU = "2026-09-03";
const FRI = "2026-09-04";
const SAT = "2026-09-05";

describe("assertAppointmentBookable — expediente que passa da meia-noite", () => {
  beforeEach(() => {
    vi.mocked(getShopOpenState).mockResolvedValue({ open: true, reason: "SCHEDULE", queueClosed: false });
  });

  const week = { 3: normal, 4: overnight, 5: normal, 6: closed };

  it.each(["22:30", "00:30"])("aceita %s na entrada da API", (time) => {
    const date = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    expect(createAppointmentSchema.safeParse({
      ...booking(date, time),
      barbershopId: "89a157a9-9c55-4588-8ac7-73892bc84913",
      serviceId: "f7ac5532-09dd-41a1-92bc-64ad855bddfc",
    }).success).toBe(true);
  });

  it("aceita quinta 22:00 (antes da meia-noite)", async () => {
    await expect(assertAppointmentBookable(booking(THU, "22:00"), makeDb(week))).resolves.not.toThrow();
  });

  it("recusa quinta 23:45 com serviço de 30 min (terminaria depois da meia-noite)", async () => {
    await expect(
      assertAppointmentBookable(booking(THU, "23:45"), makeDb(week))
    ).rejects.toMatchObject({ statusCode: 400, message: "Horário fora da agenda do estabelecimento" });
  });

  it("aceita sexta 00:30 pela madrugada de quinta", async () => {
    await expect(assertAppointmentBookable(booking(FRI, "00:30"), makeDb(week))).resolves.not.toThrow();
  });

  it("recusa sexta 00:45 (30 min passariam de 01:00)", async () => {
    await expect(
      assertAppointmentBookable(booking(FRI, "00:45"), makeDb(week))
    ).rejects.toMatchObject({ message: "Horário fora da agenda do estabelecimento" });
  });

  it("recusa sexta 03:00 (entre a madrugada e a abertura)", async () => {
    await expect(
      assertAppointmentBookable(booking(FRI, "03:00"), makeDb(week))
    ).rejects.toMatchObject({ message: "Horário fora da agenda do estabelecimento" });
  });

  it("sexta 10:00 continua aceito (expediente normal de sexta)", async () => {
    await expect(assertAppointmentBookable(booking(FRI, "10:00"), makeDb(week))).resolves.not.toThrow();
  });

  it("sábado fechado aceita só a madrugada herdada de sexta", async () => {
    const weekFridayOvernight = { 5: overnight, 6: closed };
    await expect(
      assertAppointmentBookable(booking(SAT, "00:30"), makeDb(weekFridayOvernight))
    ).resolves.not.toThrow();
    await expect(
      assertAppointmentBookable(booking(SAT, "10:00"), makeDb(weekFridayOvernight))
    ).rejects.toMatchObject({ message: "Horário fora da agenda do estabelecimento" });
  });

  it("dia fechado sem madrugada herdada segue com a mensagem antiga", async () => {
    await expect(
      assertAppointmentBookable(booking(SAT, "10:00"), makeDb({ 5: normal, 6: closed }))
    ).rejects.toMatchObject({ message: "Estabelecimento fechado neste dia" });
  });

  it("sem nenhuma escala cadastrada não restringe (comportamento antigo)", async () => {
    await expect(assertAppointmentBookable(booking(FRI, "03:00"), makeDb({}))).resolves.not.toThrow();
  });
});

describe("bloqueio de agenda", () => {
  it("recusa horário dentro de um bloqueio do salão", async () => {
    vi.mocked(getShopOpenState).mockResolvedValue({ open: true } as never);
    const db = makeDb({ 4: normal, 3: normal });
    db.calendarBlock.findMany.mockResolvedValue([
      { staffId: null, startAt: new Date("2026-09-03T13:00:00Z"), endAt: new Date("2026-09-03T14:00:00Z") },
    ]);
    db.barbershop = { findUnique: vi.fn().mockResolvedValue({ timezone: "America/Sao_Paulo" }) };
    await expect(assertAppointmentBookable(booking("2026-09-03", "10:00"), db)).rejects.toThrow("bloqueado");
    await expect(assertAppointmentBookable(booking("2026-09-03", "11:00"), db)).resolves.toBeTruthy();
  });
});

describe("bloqueio somado a horário ocupado", () => {
  it("recusa quando um profissional está bloqueado e o outro já tem cliente", async () => {
    vi.mocked(getShopOpenState).mockResolvedValue({ open: true } as never);
    const db = makeDb({ 4: normal, 3: normal });
    db.user.count.mockResolvedValue(2);
    db.calendarBlock.findMany.mockResolvedValue([
      { staffId: "a", startAt: new Date("2026-09-03T13:00:00Z"), endAt: new Date("2026-09-03T14:00:00Z") },
    ]);
    db.barbershop = { findUnique: vi.fn().mockResolvedValue({ timezone: "America/Sao_Paulo" }) };
    await expect(assertAppointmentBookable(booking("2026-09-03", "10:00"), db)).resolves.toBeTruthy();
    db.appointment.findMany.mockResolvedValue([
      { time: "10:00", staffId: "b", service: { avgTimeMinutes: 30 } },
    ]);
    await expect(assertAppointmentBookable(booking("2026-09-03", "10:00"), db)).rejects.toMatchObject({
      statusCode: 409,
    });
  });
});
