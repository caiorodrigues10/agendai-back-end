/// <reference types="vitest/globals" />
/** Contrato dos 69 fallbacks de stock — somente metadados e hashes. */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  DESIGN_STOCK_KEYS,
  DESIGN_STOCK_VARIANT_FILES,
  designStockFileNames,
  resolveDesignStockKey,
} from "./stocks";
import { loadProcessedPhoto } from "./image";

const ASSET_DIR = path.join(
  process.cwd(),
  "src/modules/posts/templates/assets/stocks/gen"
);
const MANIFEST = path.join(ASSET_DIR, "manifest.json");

type Manifest = {
  version: number;
  width: number;
  height: number;
  entries: Array<{
    name: string;
    sha256: string;
    bytes: number;
    origin: string;
  }>;
};

describe("fallbacks de stock da Fase 2", () => {
  it("registra 69 chaves exatas e resolve o sufixo pedido", () => {
    expect(DESIGN_STOCK_KEYS).toHaveLength(69);
    expect(new Set(DESIGN_STOCK_KEYS).size).toBe(69);
    expect(DESIGN_STOCK_VARIANT_FILES["barbershop-a"]).toBe("barbershop-a.jpg");
    expect(DESIGN_STOCK_VARIANT_FILES["barbershop-b"]).toBe("barbershop-b.jpg");
    expect(DESIGN_STOCK_VARIANT_FILES["barbershop-c"]).toBe("barbershop-c.jpg");
    expect(resolveDesignStockKey("law-firm-c")).toBe("law-firm-c");
    expect(resolveDesignStockKey("law-firm-d")).toBeNull();
    expect(resolveDesignStockKey("desconhecido-a")).toBeNull();
  });

  it("aceita somente as chaves canônicas como stock do motor", () => {
    expect(designStockFileNames("barbershop-b")).toEqual([
      "barbershop-b.jpg",
      "barbershop-a.jpg",
    ]);
    expect(designStockFileNames("barbershop-a")).toEqual(["barbershop-a.jpg"]);
    expect(designStockFileNames("barbershop")).toEqual(["barbershop-a.jpg"]);
    // Chave legada removida: o motor recusa em vez de ler arquivo em disco.
    expect(designStockFileNames("barber-editorial")).toBeNull();
    expect(designStockFileNames("qualquer-coisa")).toBeNull();
  });

  it("manifesto v2 e disco têm 69 JPEG 1080×1350 com hashes únicos", async () => {
    const manifest = JSON.parse(readFileSync(MANIFEST, "utf8")) as Manifest;
    expect(manifest.version).toBe(2);
    expect(manifest.entries).toHaveLength(69);
    expect(new Set(manifest.entries.map((entry) => entry.name)).size).toBe(69);

    const shas = new Set<string>();
    for (const entry of manifest.entries) {
      const file = path.join(ASSET_DIR, entry.name);
      expect(existsSync(file), entry.name).toBe(true);
      const bytes = readFileSync(file);
      expect(bytes.length, entry.name).toBe(entry.bytes);
      const sha = createHash("sha256").update(bytes).digest("hex");
      expect(sha, entry.name).toBe(entry.sha256);
      expect(entry.origin, entry.name).toBe("procedural-v2");
      shas.add(sha);

      const metadata = await sharp(bytes).metadata();
      expect(metadata.format, entry.name).toBe("jpeg");
      expect(metadata.width, entry.name).toBe(manifest.width);
      expect(metadata.height, entry.name).toBe(manifest.height);
    }
    expect(shas.size).toBe(69);
  });

  it("o motor carrega a variante física exata de cada chave", async () => {
    const a = await loadProcessedPhoto("barbershop-a");
    const b = await loadProcessedPhoto("barbershop-b");
    const c = await loadProcessedPhoto("barbershop-c");
    expect(a.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    expect(b.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    expect(c.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    expect(new Set([a, b, c]).size).toBe(3);
  });
});
