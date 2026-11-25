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
  loadDesignStockImage,
  resolveDesignStockKey,
} from "./postStockImages";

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

  it("o helper carrega a variante física exata como data-URL", () => {
    const a = loadDesignStockImage("barbershop-a");
    const b = loadDesignStockImage("barbershop-b");
    const c = loadDesignStockImage("barbershop-c");
    expect(a).toMatch(/^data:image\/jpeg;base64,/);
    expect(b).toMatch(/^data:image\/jpeg;base64,/);
    expect(c).toMatch(/^data:image\/jpeg;base64,/);
    expect(new Set([a, b, c]).size).toBe(3);
    expect(loadDesignStockImage("barbershop-d")).toBeNull();
  });
});
