import { describe, expect, it } from "vitest";
import { processNotice, type NoticeAppointment, type NoticeContext } from "./teamNotice";

const base: NoticeAppointment = {
  status: "CONFIRMED",
  cancellationSource: null,
  day: "2026-12-22",
  time: "14:00",
  customerName: "Ana",
};

function setup(over: Partial<NoticeContext> = {}) {
  const log: string[] = [];
  const ctx: NoticeContext = {
    today: "2026-12-22",
    nowTime: "08:00",
    morning: true,
    team: ["dono", "func"],
    staff: ["func"],
    photoIds: ["f1"],
    sendText: async (phone, text) => (log.push(`${phone}:${text.split(" ")[0]}`), true),
    sendPhoto: async (phone, id) => (log.push(`${phone}:${id}`), true),
    ...over,
  };
  return { ctx, log };
}

describe("avisos da equipe", () => {
  it("manda aviso e foto uma vez só", async () => {
    const first = setup();
    const state = await processNotice(base, null, first.ctx);
    expect(first.log).toEqual(["dono:📅", "dono:f1", "func:📅", "func:f1"]);
    const again = setup();
    await processNotice(base, state, again.ctx);
    expect(again.log).toEqual([]);
  });

  it("reenvia só a foto que falhou e a anexada depois", async () => {
    const state = await processNotice(base, null, setup({ sendPhoto: async () => false }).ctx);
    const retry = setup({ photoIds: ["f1", "f2"], team: ["dono"] });
    await processNotice(base, state, retry.ctx);
    expect(retry.log).toEqual(["dono:f1", "dono:f2"]);
  });

  it("avisa remarcação e repete o aviso no novo dia", async () => {
    const state = await processNotice(base, null, setup().ctx);
    const move = setup();
    const moved = await processNotice({ ...base, day: "2026-12-24" }, state, move.ctx);
    expect(move.log).toEqual(["dono:🔁", "func:🔁"]);
    const later = setup({ today: "2026-12-24", team: ["func"] });
    await processNotice({ ...base, day: "2026-12-24" }, moved, later.ctx);
    expect(later.log).toEqual(["func:📅", "func:f1"]);
  });

  it("avisa cancelamento a quem sabia e aos funcionários, uma vez", async () => {
    const cancelled = { ...base, status: "CANCELLED" };
    const fresh = setup();
    const state = await processNotice(cancelled, null, fresh.ctx);
    expect(fresh.log).toEqual(["func:❌"]);
    const again = setup();
    await processNotice(cancelled, state, again.ctx);
    expect(again.log).toEqual([]);
    const told = setup();
    await processNotice(cancelled, await processNotice(base, null, setup().ctx), told.ctx);
    expect(told.log).toEqual(["dono:❌", "func:❌"]);
  });

  it("não repete o que a versão anterior já avisou", async () => {
    const run = setup();
    await processNotice(base, { legacy: true, slot: "2026-12-22 14:00" }, run.ctx);
    expect(run.log).toEqual([]);
  });

  it("avisa na hora um agendamento novo de outro dia, uma vez", async () => {
    const item = { ...base, day: "2026-12-28", isNew: true };
    const first = setup();
    const state = await processNotice(item, null, first.ctx);
    expect(first.log).toEqual(["dono:🆕", "func:🆕"]);
    const again = setup();
    await processNotice(item, state, again.ctx);
    expect(again.log).toEqual([]);
  });

  it("agendamento novo para hoje não repete o aviso do dia", async () => {
    const run = setup();
    await processNotice({ ...base, isNew: true }, null, run.ctx);
    expect(run.log).toEqual(expect.arrayContaining(["dono:🆕", "func:🆕", "dono:f1", "func:f1"]));
    expect(run.log).toHaveLength(4);
    expect(run.log.filter((line) => line.endsWith("📅"))).toEqual([]);
  });

  it("avisa a remarcação mesmo a quem nunca tinha sido avisado", async () => {
    const known = { slot: "2026-12-28 14:00", told: [] };
    const run = setup();
    await processNotice({ ...base, day: "2026-12-29" }, known, run.ctx);
    expect(run.log).toEqual(["dono:🔁", "func:🔁"]);
  });
});
