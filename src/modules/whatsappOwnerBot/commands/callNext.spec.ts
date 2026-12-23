/// <reference types="vitest/globals" />

import { closeDayCommands } from "./closeDayCommands";
import type { OwnerBotCommandContext } from "./types";

const command = closeDayCommands.find((item) => item.id === "queue.callNext")!;

const context = (confirmed: boolean, callQueueItem = vi.fn()) =>
  ({
    actor: { barbershopId: "shop-1", userId: "u", role: "OWNER" },
    confirmed,
    segment: null,
    now: new Date("2026-12-23T15:00:00Z"),
    timezone: "America/Sao_Paulo",
    actions: {
      callQueueItem,
      openDay: async () => ({
        queue: [
          { id: "a", status: "IN_CHAIR", customerName: "Ana", serviceName: "Corte" },
          { id: "b", status: "WAITING", customerName: "Bia", serviceName: "Corte" },
        ],
      }),
    },
  }) as unknown as OwnerBotCommandContext;

describe("chamar próximo", () => {
  it("pede confirmação sem mudar a fila", async () => {
    const call = vi.fn();
    const out = await command.run(context(false, call), {} as never);
    expect(out.confirmation?.summary).toContain("Bia");
    expect(call).not.toHaveBeenCalled();
  });

  it("confirmado, chama quem está esperando há mais tempo", async () => {
    const call = vi.fn();
    await command.run(context(true, call), {} as never);
    expect(call).toHaveBeenCalledWith("b", expect.anything());
  });
});
