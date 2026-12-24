import { describe, expect, it } from "vitest";
import { loadPresentationImage } from "@/shared/container/providers/OutreachWhatsAppProvider/implementations/EvolutionOutreachWhatsAppProvider";

describe("imagem de apresentação", () => {
  it("está no projeto e é um PNG", async () => {
    expect((await loadPresentationImage())?.startsWith("iVBOR")).toBe(true);
  });
});
