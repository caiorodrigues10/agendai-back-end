/// <reference types="vitest/globals" />
import {
  computeShopOpenState,
  isOvernightHours,
  overnightTailMinutes,
  previousWeekday,
  serviceWindowsForDate,
  type ComputeShopOpenStateInput,
} from "./shopOpenState";

const weekly = { isOpen: true, openTime: "09:00", closeTime: "18:00" };
const tz = "America/Sao_Paulo";

function base(overrides: Partial<ComputeShopOpenStateInput> = {}): ComputeShopOpenStateInput {
  return {
    now: new Date("2026-09-02T15:00:00-03:00"),
    timeZone: tz,
    manualStatus: "AUTO",
    manualStatusSetAt: null,
    openingMode: "SCHEDULE",
    queueClosedAt: null,
    weekly,
    ...overrides,
  };
}

describe("computeShopOpenState", () => {
  it("segue a agenda semanal dentro do horário", () => {
    const state = computeShopOpenState(base());
    expect(state).toEqual({ open: true, reason: "SCHEDULE", queueClosed: false });
  });

  it("fecha fora do horário padrão", () => {
    const state = computeShopOpenState(base({ now: new Date("2026-09-02T21:00:00-03:00") }));
    expect(state.open).toBe(false);
    expect(state.reason).toBe("OUTSIDE_HOURS");
  });

  it("OPEN manual abre mesmo fora do horário, no mesmo dia", () => {
    const state = computeShopOpenState(
      base({
        now: new Date("2026-09-02T21:00:00-03:00"),
        manualStatus: "OPEN",
        manualStatusSetAt: new Date("2026-09-02T12:00:00-03:00"),
      })
    );
    expect(state).toMatchObject({ open: true, reason: "MANUAL_OPEN" });
  });

  it("OPEN manual expira no dia seguinte", () => {
    const state = computeShopOpenState(
      base({
        now: new Date("2026-09-03T10:00:00-03:00"),
        manualStatus: "OPEN",
        manualStatusSetAt: new Date("2026-09-02T21:00:00-03:00"),
        weekly,
      })
    );
    expect(state.reason).not.toBe("MANUAL_OPEN");
  });

  it("CLOSED manual persiste até reabrir", () => {
    const state = computeShopOpenState(
      base({
        now: new Date("2026-09-04T12:00:00-03:00"),
        manualStatus: "CLOSED",
        manualStatusSetAt: new Date("2026-09-02T10:00:00-03:00"),
      })
    );
    expect(state).toMatchObject({ open: false, reason: "MANUAL_CLOSED" });
  });

  it("modo MANUAL não abre sozinho", () => {
    const state = computeShopOpenState(base({ openingMode: "MANUAL" }));
    expect(state).toMatchObject({ open: false, reason: "MANUAL_MODE_NOT_OPENED" });
  });

  it("modo MANUAL + OPEN do dia abre", () => {
    const state = computeShopOpenState(
      base({
        openingMode: "MANUAL",
        manualStatus: "OPEN",
        manualStatusSetAt: new Date("2026-09-02T08:00:00-03:00"),
      })
    );
    expect(state).toMatchObject({ open: true, reason: "MANUAL_OPEN" });
  });

  it("override de hoje não fecha data futura", () => {
    const state = computeShopOpenState(
      base({
        dateYmd: "2026-09-10",
        forDateOnly: true,
        manualStatus: "CLOSED",
        manualStatusSetAt: new Date("2026-09-02T10:00:00-03:00"),
      })
    );
    expect(state.open).toBe(true);
    expect(state.reason).toBe("SCHEDULE");
  });

  it("fila fechada no mesmo dia não fecha o salão", () => {
    const state = computeShopOpenState(
      base({ queueClosedAt: new Date("2026-09-02T11:00:00-03:00") })
    );
    expect(state.open).toBe(true);
    expect(state.queueClosed).toBe(true);
  });

  it("fila fechada ontem já expirou", () => {
    const state = computeShopOpenState(
      base({ queueClosedAt: new Date("2026-09-01T18:00:00-03:00") })
    );
    expect(state.queueClosed).toBe(false);
  });
});

describe("expediente que passa da meia-noite (09:00–01:00)", () => {
  // 2026-09-03 é quinta-feira; 2026-09-04 é sexta-feira.
  const overnight = { isOpen: true, openTime: "09:00", closeTime: "01:00" };
  const normal = { isOpen: true, openTime: "09:00", closeTime: "19:00" };
  const closed = { isOpen: false, openTime: "09:00", closeTime: "18:00" };

  it("helpers: detecta overnight e calcula a cauda", () => {
    expect(isOvernightHours(overnight)).toBe(true);
    expect(isOvernightHours(normal)).toBe(false);
    expect(isOvernightHours({ openTime: "09:00", closeTime: "09:00" })).toBe(false);
    expect(overnightTailMinutes(overnight)).toBe(60);
    expect(overnightTailMinutes(normal)).toBe(0);
    expect(overnightTailMinutes(closed)).toBe(0);
    expect(previousWeekday(0)).toBe(6);
    expect(previousWeekday(4)).toBe(3);
  });

  it("serviceWindowsForDate junta a cauda de ontem com o expediente de hoje", () => {
    expect(serviceWindowsForDate(normal, overnight)).toEqual([
      { start: 0, end: 60 },
      { start: 540, end: 1140 },
    ]);
    expect(serviceWindowsForDate(overnight, null)).toEqual([{ start: 540, end: 1440 }]);
    expect(serviceWindowsForDate(closed, overnight)).toEqual([{ start: 0, end: 60 }]);
    expect(serviceWindowsForDate(closed, normal)).toEqual([]);
  });

  it("quinta 23:00 está aberto", () => {
    const state = computeShopOpenState(
      base({ now: new Date("2026-09-03T23:00:00-03:00"), weekly: overnight, previousWeekly: normal })
    );
    expect(state).toMatchObject({ open: true, reason: "SCHEDULE" });
  });

  it("quinta 08:00 ainda está fechado (antes de abrir)", () => {
    const state = computeShopOpenState(
      base({ now: new Date("2026-09-03T08:00:00-03:00"), weekly: overnight, previousWeekly: normal })
    );
    expect(state).toMatchObject({ open: false, reason: "OUTSIDE_HOURS" });
  });

  it("sexta 00:30 está aberto pela madrugada de quinta", () => {
    const state = computeShopOpenState(
      base({ now: new Date("2026-09-04T00:30:00-03:00"), weekly: normal, previousWeekly: overnight })
    );
    expect(state).toMatchObject({ open: true, reason: "SCHEDULE" });
  });

  it("sexta 01:00 em ponto já fechou", () => {
    const state = computeShopOpenState(
      base({ now: new Date("2026-09-04T01:00:00-03:00"), weekly: normal, previousWeekly: overnight })
    );
    expect(state).toMatchObject({ open: false, reason: "OUTSIDE_HOURS" });
  });

  it("sexta 03:00 continua fechado (entre a madrugada e a abertura)", () => {
    const state = computeShopOpenState(
      base({ now: new Date("2026-09-04T03:00:00-03:00"), weekly: normal, previousWeekly: overnight })
    );
    expect(state.open).toBe(false);
  });

  it("dia sem expediente próprio ainda abre na madrugada herdada", () => {
    const madrugada = computeShopOpenState(
      base({ now: new Date("2026-09-05T00:30:00-03:00"), weekly: closed, previousWeekly: overnight })
    );
    expect(madrugada.open).toBe(true);
    const manha = computeShopOpenState(
      base({ now: new Date("2026-09-05T10:00:00-03:00"), weekly: closed, previousWeekly: overnight })
    );
    expect(manha).toMatchObject({ open: false, reason: "SCHEDULE" });
  });

  it("reserva por data (forDateOnly): dia fechado com madrugada herdada é reservável", () => {
    const state = computeShopOpenState(
      base({
        now: new Date("2026-09-01T12:00:00-03:00"),
        dateYmd: "2026-09-05",
        forDateOnly: true,
        weekly: closed,
        previousWeekly: overnight,
      })
    );
    expect(state.open).toBe(true);
  });

  it("sem previousWeekly o comportamento antigo não muda", () => {
    const state = computeShopOpenState(
      base({ now: new Date("2026-09-04T00:30:00-03:00"), weekly: normal })
    );
    expect(state).toMatchObject({ open: false, reason: "OUTSIDE_HOURS" });
  });
});
