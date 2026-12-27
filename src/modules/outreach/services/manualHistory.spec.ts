import { describe, expect, it, vi } from "vitest";

const updateMany = vi.hoisted(() => vi.fn());
vi.mock("@/libs/prismaClient", () => ({ prisma: { outreachManualSend: { updateMany } } }));

import { saveManualStatus } from "./manualHistory";

describe("histórico do envio direto", () => {
  it("só avança a situação da entrega", async () => {
    await saveManualStatus("m1", "DELIVERY_ACK");
    expect(updateMany).toHaveBeenCalledWith({ where: { providerId: "m1", status: { in: ["PENDING", "SENT"] } }, data: { status: "DELIVERED" } });
  });
});
