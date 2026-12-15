import { describe, expect, it, vi } from "vitest";
import { InMemoryWhatsAppAiStore } from "./whatsappAiStore";

describe("whatsappAiStore em memória — processamento e seleção", () => {
  it("begin/release permite retry; complete bloqueia reprocessamento", async () => {
    const store = new InMemoryWhatsAppAiStore();

    expect(await store.beginMessageProcessing("m1")).toBe(true);
    expect(await store.beginMessageProcessing("m1")).toBe(false);

    await store.releaseMessageProcessing("m1");
    expect(await store.beginMessageProcessing("m1")).toBe(true);

    await store.completeMessageProcessing("m1");
    expect(await store.beginMessageProcessing("m1")).toBe(false);
  });

  it("unidade selecionada persiste", async () => {
    const store = new InMemoryWhatsAppAiStore();
    await store.setSelectedSalon("5511999999999", "shop-2");
    expect(await store.getSelectedSalon("5511999999999")).toBe("shop-2");
  });

  it("seleção pendente expira pelo TTL de gravação no fallback", async () => {
    vi.useFakeTimers();
    try {
      const store = new InMemoryWhatsAppAiStore();
      await store.setSelection("5511", { options: [], createdAt: Date.now() });
      expect(await store.getSelection("5511")).not.toBeNull();
      vi.setSystemTime(Date.now() + 16 * 60 * 1000);
      expect(await store.getSelection("5511")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
