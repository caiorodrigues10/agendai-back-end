import { describe, expect, it, vi } from "vitest";
import { loadBookedCombo } from "./resolveComboBooking";

describe("combo já reservado", () => {
  it("soma a duração e junta as modalidades de todos os serviços", async () => {
    const tx = {
      serviceCombo: {
        findFirst: vi.fn(async () => ({
          durationMinutes: null,
          eligibleProfessionalIds: [],
          items: [
            { service: { id: "a", avgTimeMinutes: 30, area: "HAIR" } },
            { service: { id: "b", avgTimeMinutes: 60, area: "LASH" } },
          ],
        })),
      },
    } as any;
    const combo = await loadBookedCombo(tx, "shop", "combo");
    expect(combo?.durationMinutes).toBe(90);
    expect(combo?.areas).toEqual(["HAIR", "LASH"]);
  });
});
