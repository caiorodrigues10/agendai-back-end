/// <reference types="vitest/globals" />
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { measurePhotoZone, scrimOpacity } from "./contrast";

/** PNG sintético 1000×1000: metade `value` no topo, metade 0 na base. */
async function halfToneDataUri(topValue: number): Promise<string> {
  const raw = Buffer.alloc(1000 * 1000 * 3, 0);
  for (let y = 0; y < 500; y += 1) raw.fill(topValue, y * 3000, (y + 1) * 3000);
  const png = await sharp(raw, { raw: { width: 1000, height: 1000, channels: 3 } })
    .png()
    .toBuffer();
  return `data:image/png;base64,${png.toString("base64")}`;
}

/** PNG sintético 1000×1000: metade esquerda `value`, metade direita 0. */
async function halfToneDataUriVertical(topValue: number): Promise<string> {
  const raw = Buffer.alloc(1000 * 1000 * 3, 0);
  for (let y = 0; y < 1000; y += 1) raw.fill(topValue, y * 3000, y * 3000 + 1500);
  const png = await sharp(raw, { raw: { width: 1000, height: 1000, channels: 3 } })
    .png()
    .toBuffer();
  return `data:image/png;base64,${png.toString("base64")}`;
}

describe("scrimOpacity", () => {
  it("exige mais scrim para uma zona clara do que para uma zona escura", () => {
    const light = scrimOpacity({ r: 245, g: 245, b: 245, luminance: 0.9 }, "#FFFFFF");
    const dark = scrimOpacity({ r: 10, g: 10, b: 10, luminance: 0.01 }, "#FFFFFF");

    expect(light).toBeGreaterThan(dark);
    expect(light).toBeLessThanOrEqual(0.8);
    expect(dark).toBeGreaterThanOrEqual(0);
  });

  it("mantém o scrim dentro do teto configurado", () => {
    // Tinta cinza médio sobre zona branca: nem com o teto (0,8) o alvo AA é
    // atingido — a função devolve o teto e nunca ultrapassa.
    const opacity = scrimOpacity({ r: 255, g: 255, b: 255, luminance: 1 }, "#888888");
    expect(opacity).toBe(0.8);
    expect(opacity).toBeLessThanOrEqual(0.8);
  });
});

describe("measurePhotoZone — recorte cover, focal e zona", () => {
  it("respeita o focal vertical ao escolher a faixa da foto", async () => {
    const src = await halfToneDataUri(255);
    const rect = { x: 0, y: 0, w: 1000, h: 500 };

    const top = await measurePhotoZone(src, rect, rect, { x: 0.5, y: 0 });
    const bottom = await measurePhotoZone(src, rect, rect, { x: 0.5, y: 1 });

    expect(top).not.toBeNull();
    expect(bottom).not.toBeNull();
    expect(top!.luminance).toBeGreaterThan(0.8);
    expect(bottom!.luminance).toBeLessThan(0.05);
  });

  it("respeita o focal horizontal ao escolher a coluna da foto", async () => {
    const src = await halfToneDataUriVertical(255);
    const rect = { x: 0, y: 0, w: 500, h: 1000 };

    const left = await measurePhotoZone(src, rect, rect, { x: 0, y: 0.5 });
    const right = await measurePhotoZone(src, rect, rect, { x: 1, y: 0.5 });

    expect(left!.luminance).toBeGreaterThan(0.8);
    expect(right!.luminance).toBeLessThan(0.05);
  });

  it("mapeia a zona do canvas para o recorte realmente exibido", async () => {
    const src = await halfToneDataUriVertical(255);
    const rect = { x: 0, y: 0, w: 1000, h: 1000 };

    const leftZone = await measurePhotoZone(src, rect, { x: 0, y: 0, w: 500, h: 1000 });
    const rightZone = await measurePhotoZone(src, rect, { x: 500, y: 0, w: 500, h: 1000 });

    expect(leftZone!.luminance).toBeGreaterThan(0.8);
    expect(rightZone!.luminance).toBeLessThan(0.05);
  });

  it("considera só a interseção entre zona e foto e devolve null sem interseção", async () => {
    const src = await halfToneDataUriVertical(255);
    const rect = { x: 100, y: 100, w: 400, h: 400 };

    // Zona que começa dentro da foto e termina fora: só a parte de dentro conta.
    const partial = await measurePhotoZone(src, rect, { x: 300, y: 100, w: 400, h: 400 });
    expect(partial).not.toBeNull();

    const disjoint = await measurePhotoZone(src, rect, { x: 700, y: 700, w: 100, h: 100 });
    expect(disjoint).toBeNull();
  });

  it("devolve null quando a foto não carrega (o chamador usa o scrim padrão)", async () => {
    const rect = { x: 0, y: 0, w: 100, h: 100 };
    expect(await measurePhotoZone("stock-que-nao-existe", rect, rect)).toBeNull();
    expect(await measurePhotoZone("https://evil.example.com/x.png", rect, rect)).toBeNull();
  });
});
