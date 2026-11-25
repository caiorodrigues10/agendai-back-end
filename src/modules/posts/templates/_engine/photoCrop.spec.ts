/// <reference types="vitest/globals" />
import { describe, expect, it } from "vitest";
import { coverCropGeometry } from "./photoCrop";

describe("coverCropGeometry", () => {
  it("usa o mesmo recorte cover para qualquer fonte do focal", () => {
    const left = coverCropGeometry(2000, 1000, 1000, 1000, { x: 0, y: 0.5 });
    const center = coverCropGeometry(2000, 1000, 1000, 1000, { x: 0.5, y: 0.5 });
    const right = coverCropGeometry(2000, 1000, 1000, 1000, { x: 1, y: 0.5 });

    expect(left.left).toBe(0);
    expect(center.left).toBe(500);
    expect(right.left).toBe(1000);
    expect(left.width).toBe(1000);
    expect(left.height).toBe(1000);
    expect(center.width).toBe(1000);
    expect(right.width).toBe(1000);
  });

  it("limita o focal ao espaço realmente croppável", () => {
    // Fonte 1000×1000 em caixa 1000×500: sobra croppável só na vertical
    // (500 px). No eixo horizontal não há folga → left = 0, mesmo com
    // focal.x = 1. Na vertical o focal y = 1 mantém a metade inferior
    // visível (top = 500) — é a mesma matemática do render e da medição
    // de scrim.
    const crop = coverCropGeometry(1000, 1000, 1000, 500, { x: 1, y: 1 });
    expect(crop.left).toBe(0);
    expect(crop.top).toBe(500);
    expect(crop.width).toBe(1000);
    expect(crop.height).toBe(500);

    // Focal no topo: a metade superior fica visível.
    const topCrop = coverCropGeometry(1000, 1000, 1000, 500, { x: 0.5, y: 0 });
    expect(topCrop.top).toBe(0);
    expect(topCrop.height).toBe(500);

    // Sem folga nos dois eixos: o recorte é a própria imagem.
    const exact = coverCropGeometry(1000, 500, 1000, 500, { x: 1, y: 1 });
    expect(exact.left).toBe(0);
    expect(exact.top).toBe(0);
    expect(exact.width).toBe(1000);
    expect(exact.height).toBe(500);
  });
});
