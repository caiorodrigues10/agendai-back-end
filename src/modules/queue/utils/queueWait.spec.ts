import { describe, expect, it, vi } from "vitest";

vi.mock("@/shared/infra/queue", () => ({ enqueueWhatsApp: vi.fn(async () => undefined) }));

import { enqueueWhatsApp } from "@/shared/infra/queue";
import { projectLine } from "@/modules/queue/utils/queueArea";
import { estimateForArea } from "@/modules/queue/useCases/getQueueWaitEstimate/GetQueueWaitEstimateUseCase";
import { NotifyQueuePositionUpdatesUseCase } from "@/modules/queue/useCases/notifyQueuePositionUpdates/NotifyQueuePositionUpdatesUseCase";

const entry = (id: string, serviceArea: string, minutes: number) => ({
  id,
  customerName: id,
  whatsapp: "5511999999999",
  serviceArea,
  serviceAvgTimeMinutes: minutes,
});
const line = [entry("unha1", "NAILS", 40), entry("cilios1", "LASH", 90), entry("unha2", "NAILS", 30)];

describe("espera por modalidade", () => {
  it("soma só quem está na fila da mesma modalidade", () => {
    const estimate = estimateForArea(
      { peopleAhead: 3, estimatedWaitMinutes: 160, items: line as never },
      "LASH",
      "NAIL_STUDIO"
    );
    expect(estimate).toMatchObject({ peopleAhead: 1, estimatedWaitMinutes: 90 });
  });

  it("o robô numera a posição dentro de cada fila", async () => {
    vi.stubEnv("EVOLUTION_INSTANCE_NAME", "inst");
    const repo = {
      findWaitingByBarbershop: async () => line,
      markNotifiedPosition: vi.fn(async () => undefined),
    };
    const shops = { findById: async () => ({ name: "Studio", businessSegment: "NAIL_STUDIO" }) };

    await new NotifyQueuePositionUpdatesUseCase(repo as never, shops as never).execute("shop");

    expect(repo.markNotifiedPosition.mock.calls).toEqual([["unha1", 1], ["cilios1", 1], ["unha2", 2]]);
    const last = vi.mocked(enqueueWhatsApp).mock.calls[2][0].message;
    expect(last).toContain("40 min");
  });
});

describe("profissional em duas modalidades", () => {
  const two = [entry("unha", "NAILS", 40), entry("cilios", "LASH", 90)];

  it("não atende as duas filas ao mesmo tempo", () => {
    const staff = [{ id: "ana", serviceAreas: ["NAILS", "LASH"] }];
    expect(projectLine(two, "NAIL_STUDIO", staff).starts).toEqual([0, 40]);
  });

  it("filas seguem em paralelo quando cada uma tem a sua profissional", () => {
    const staff = [
      { id: "ana", serviceAreas: [] },
      { id: "bia", serviceAreas: ["NAILS"] },
    ];
    expect(projectLine(two, "NAIL_STUDIO", staff).starts).toEqual([0, 0]);
  });
});

describe("duas profissionais na mesma modalidade", () => {
  const nails = [entry("a", "NAILS", 40), entry("b", "NAILS", 30)];
  const employee = (id: string) => ({ id, serviceAreas: ["NAILS"], role: "EMPLOYEE" });

  it("atendem em paralelo no salão de beleza", () => {
    const line = projectLine(nails, "NAIL_STUDIO", [employee("ana"), employee("bia")]);
    expect(line.starts).toEqual([0, 0]);
    expect(line.next("NAILS")).toBe(30);
  });

  it("não conta a dona sem modalidade marcada", () => {
    const owner = { id: "dona", serviceAreas: [], role: "OWNER" };
    expect(projectLine(nails, "NAIL_STUDIO", [owner, employee("ana")]).starts).toEqual([0, 40]);
  });
});
