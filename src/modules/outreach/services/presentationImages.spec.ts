import { describe, expect, it } from "vitest";
import { loadPresentationImages } from "@/shared/container/providers/OutreachWhatsAppProvider/implementations/EvolutionOutreachWhatsAppProvider";

describe("imagens de apresentação", () => {
  it("estão no projeto", async () => {
    expect(await loadPresentationImages()).toHaveLength(4);
  });
});
