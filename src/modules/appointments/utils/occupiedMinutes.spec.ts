import { describe, expect, it } from "vitest";
import { occupiedMinutes } from "./occupiedMinutes";

const service = { avgTimeMinutes: 30 };

describe("occupiedMinutes", () => {
  it("combo ocupa a soma registrada na reserva", () => {
    expect(occupiedMinutes({ comboId: "c", service, items: [{ durationMinutes: 90 }] })).toBe(90);
  });

  it("combo sem linhas usa a duração do combo ou a soma dos serviços", () => {
    const items = [{ service }, { service: { avgTimeMinutes: 60 } }];
    expect(occupiedMinutes({ comboId: "c", service, combo: { durationMinutes: 75, items } })).toBe(75);
    expect(occupiedMinutes({ comboId: "c", service, combo: { durationMinutes: null, items } })).toBe(90);
  });

  it("serviço avulso continua como antes", () => {
    expect(occupiedMinutes({ service })).toBe(30);
    expect(occupiedMinutes({ service: null })).toBe(30);
  });
});

describe("serviços adicionais", () => {
  it("somam ao tempo do serviço, na quantidade escolhida", () => {
    expect(
      occupiedMinutes({
        service: { avgTimeMinutes: 30 },
        addons: [{ durationMinutes: 15, quantity: 2 }],
      })
    ).toBe(60);
  });
});
