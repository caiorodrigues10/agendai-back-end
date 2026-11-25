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
  width: number;
  height: number;
  entries: Array<{
    key: string;
    file: string;
    sha256: string;
    dHash: string;
    bytes: number;
    width: number;
    height: number;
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

  it("manifesto e disco têm 69 JPEG 1080×1350 com hashes únicos", async () => {
    const manifest = JSON.parse(readFileSync(MANIFEST, "utf8")) as Manifest;
    expect(manifest.entries).toHaveLength(69);
    expect(new Set(manifest.entries.map((entry) => entry.key)).size).toBe(69);

    const shas = new Set<string>();
    const hashes = new Set<string>();
    for (const entry of manifest.entries) {
      const file = path.join(ASSET_DIR, entry.file);
      expect(existsSync(file), entry.file).toBe(true);
      const bytes = readFileSync(file);
      expect(bytes.length, entry.file).toBe(entry.bytes);
      const sha = createHash("sha256").update(bytes).digest("hex");
      expect(sha, entry.file).toBe(entry.sha256);
      shas.add(sha);

      const metadata = await sharp(bytes).metadata();
      expect(metadata.format, entry.file).toBe("jpeg");
      expect(metadata.width, entry.file).toBe(manifest.width);
      expect(metadata.height, entry.file).toBe(manifest.height);
      expect(entry.width, entry.file).toBe(manifest.width);
      expect(entry.height, entry.file).toBe(manifest.height);
      hashes.add(entry.dHash);
    }
    expect(shas.size).toBe(69);
    expect(hashes.size).toBe(69);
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
