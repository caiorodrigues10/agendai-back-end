/// <reference types="vitest/globals" />
import { buildClientScheduleMessage } from "./notifyClientSchedule";
import { reminderKey, reminderMark } from "./reminderSchedule";

const appt = { id: "a1", date: "2026-12-23", time: "14:00" };

describe("avisos de agendamento ao cliente", () => {
  it("monta confirmação e remarcação", () => {
    const base = { clientName: "Ana Souza", shopName: "Studio", serviceName: "Corte", dateTimeFormatted: "23/12/2026 às 14:00" };
    expect(buildClientScheduleMessage({ ...base, kind: "confirmation" })).toContain("confirmado");
    expect(buildClientScheduleMessage({ ...base, kind: "rescheduled" })).toContain("remarcado");
  });

  it("véspera não marca o lembrete do dia", () => {
    const mark = reminderMark("a1", reminderKey("reminder-eve", appt));
    expect(Object.keys(mark.data)).toEqual(["reminderEveSentAt"]);
    expect(mark.where).toMatchObject({ id: "a1", time: "14:00" });
  });

  it("lembrete do dia continua marcando reminderSentAt", () => {
    const mark = reminderMark("a1", reminderKey("reminder", appt));
    expect(Object.keys(mark.data)).toEqual(["reminderSentAt"]);
  });
});
