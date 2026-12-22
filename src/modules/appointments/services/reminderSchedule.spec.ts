import { describe, expect, it } from "vitest";
import { reminderKey, reminderSentWhere } from "./reminderSchedule";

const appt = { id: "a1", date: new Date("2026-12-22T00:00:00Z"), time: "10:00" };

describe("reminderSchedule", () => {
  it("muda a chave quando o agendamento é remarcado", () => {
    expect(reminderKey("reminder", { ...appt, time: "11:00" })).not.toBe(reminderKey("reminder", appt));
  });

  it("só marca como enviado o horário que o lembrete anunciou", () => {
    expect(reminderSentWhere("a1", reminderKey("reminder", appt))).toEqual({
      id: "a1",
      date: new Date("2026-12-22"),
      time: "10:00",
    });
    expect(reminderSentWhere("a1", "reminder:a1")).toEqual({ id: "a1" });
  });
});
