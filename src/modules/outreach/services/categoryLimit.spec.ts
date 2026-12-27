import { describe, expect, it, vi } from "vitest";
import { container } from "tsyringe";
import { ProcessOutreachTickUseCase } from "../useCases/ProcessOutreachTickUseCase";
import * as limits from "./categoryLimit";

describe("limite diário por categoria", () => {
  it("segura a campanha quando a categoria atinge o limite", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-28T15:00:00Z") });
    process.env.EVOLUTION_OUTREACH_INSTANCE_NAME = "teste";
    vi.spyOn(limits, "getCategoryLimit").mockResolvedValue(2);
    const campaigns = {
      findById: vi.fn().mockResolvedValue({ id: "c1", status: "RUNNING", category: "cat-spa", message: "oi" }),
      countSentSince: vi.fn(async (_since: Date, scope?: { category?: string }) => (scope?.category === "cat-spa" ? 2 : 0)),
    };
    const whatsapp = { isOutboundPaused: vi.fn().mockResolvedValue(false), getInstanceStatus: vi.fn(), sendMessage: vi.fn() };
    const tick = new ProcessOutreachTickUseCase(campaigns as never, whatsapp as never);
    const result = await tick.execute("c1");
    expect(JSON.stringify(result)).toContain("limite diário da categoria");
    expect(whatsapp.sendMessage).not.toHaveBeenCalled();
    container.reset();
    vi.useRealTimers();
  });
});
