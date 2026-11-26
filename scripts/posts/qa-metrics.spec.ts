/// <reference types="vitest/globals" />
import { describe, expect, it } from "vitest";
import {
  assessEmptyAreaRatio,
  emptyAreaRatio,
} from "./qa-metrics";
import { MAX_EMPTY_AREA_RATIO_BY_FORMAT } from "./qa-policy";

describe("métrica de área vazia", () => {
  it("calcula a fração de linhas sem conteúdo do dono", () => {
    const ratio = emptyAreaRatio(
      [{ id: "headline", x: 0, y: 100, w: 500, h: 200 }],
      "square",
    );
    expect(ratio).toBeCloseTo(880 / 1080, 10);
  });

  it("trata o limite exato como alerta sem reprovar", () => {
    const result = assessEmptyAreaRatio(
      MAX_EMPTY_AREA_RATIO_BY_FORMAT.square,
      "square",
    );
    expect(result.outcome).toBe("warning");
    expect(result.slackPercentagePoints).toBe(0);
  });

  it("alerta quando a folga é menor que 3 pontos percentuais", () => {
    const result = assessEmptyAreaRatio(0.520_001, "square");
    expect(result.outcome).toBe("warning");
    expect(result.slackPercentagePoints).toBeCloseTo(2.999_9, 4);
  });

  it("não alerta quando a folga é exatamente 3 pontos percentuais", () => {
    const result = assessEmptyAreaRatio(0.52, "square");
    expect(result.outcome).toBe("ok");
    expect(result.slackPercentagePoints).toBeCloseTo(3, 10);
  });

  it("reprova acima do teto e rejeita razões inválidas", () => {
    expect(assessEmptyAreaRatio(0.550_001, "square").outcome).toBe("failure");
    expect(assessEmptyAreaRatio(Number.NaN, "square").outcome).toBe("invalid");
    expect(assessEmptyAreaRatio(-0.01, "square").outcome).toBe("invalid");
  });
});
